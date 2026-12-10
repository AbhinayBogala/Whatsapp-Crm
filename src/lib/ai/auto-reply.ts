import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { notifyHandoff } from '@/lib/notifications/handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { markdownToWhatsApp } from '@/lib/whatsapp/markdown-to-whatsapp'
import {
  automationRepliesNow,
  type ResponderAutomation,
  type ResponderStep,
} from './auto-responder-check'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** Text of the customer message. Lets a keyword automation that does
   *  NOT match this message leave the reply to the bot. */
  messageText?: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * With a configured wait (`autoReplyDelaySeconds`) it sleeps first, then
 * stands down if a newer message or a human took over meanwhile — the
 * webhook schedules this in its own `after()` so the wait never holds
 * up the rest of the inbound processing.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    messageText,
  } = args

  try {
    const db = supabaseAdmin()

    // The three gate lookups are independent, so they run together —
    // one database round trip of waiting instead of three.
    const [config, autoRespondersRes, convRes] = await Promise.all([
      loadAiConfig(db, accountId),
      // Deterministic, user-configured responders win over the LLM — the
      // caller already excludes messages a Flow consumed. Message-level
      // automations (`new_message_received` / `keyword_match`) are
      // dispatched independently for this same inbound and may send their
      // own reply, so if the account has any active one we stand down to
      // avoid double-texting the customer. (Relationship triggers like
      // `first_inbound_message` don't count — they're not per-message
      // auto-responders.)
      db
        .from('automations')
        .select('id, trigger_type, trigger_config')
        .eq('account_id', accountId)
        .eq('is_active', true)
        .in('trigger_type', ['new_message_received', 'keyword_match'])
        .limit(100),
      db
        .from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
        .eq('id', conversationId)
        .maybeSingle(),
    ])
    if (!config || !config.autoReplyEnabled) return

    // Stand down only if one of them really answers THIS message now (a
    // Follow-up that waits 23 hours first must not switch the bot off).
    if (autoRespondersRes.error) return // can't tell: don't risk a double reply
    const autoResponders = (autoRespondersRes.data ?? []) as ResponderAutomation[]
    if (autoResponders.length > 0) {
      const { data: steps, error: stepsErr } = await db
        .from('automation_steps')
        .select('id, automation_id, step_type, step_config, parent_step_id, branch, position')
        .in(
          'automation_id',
          autoResponders.map((a) => a.id),
        )
      if (stepsErr) return
      if (automationRepliesNow(autoResponders, (steps ?? []) as ResponderStep[], messageText)) {
        return
      }
    }

    const { data: conv, error: convErr } = convRes
    if (convErr || !conv) return
    if (conv.assigned_agent_id) return // a human owns this thread
    if (conv.ai_autoreply_disabled) return // handed off / turned off here
    // The cap stops a runaway back-and-forth (e.g. two bots texting each
    // other), not a customer who comes back later. It used to count
    // forever, so after a few replies in a chat the bot went silent there
    // for good until someone pressed "Resume AI". Once the bot has been
    // quiet in this chat for a while, give it a fresh budget.
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) {
      const fresh = await resetCapIfQuiet(db, conversationId)
      if (!fresh) return
    }

    // Configured wait before replying. Afterwards, stand down if anything
    // happened in the thread meanwhile: a newer customer message gets its
    // own dispatch (which answers everything, with the full context), and
    // a human reply or assignment means the thread is being handled.
    if (config.autoReplyDelaySeconds > 0) {
      await sleep(config.autoReplyDelaySeconds * 1000)
      if (
        inboundMessageId &&
        (await hasNewerMessage(db, conversationId, inboundMessageId))
      ) {
        return
      }
      const { data: fresh } = await db
        .from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled')
        .eq('id', conversationId)
        .maybeSingle()
      if (!fresh || fresh.assigned_agent_id || fresh.ai_autoreply_disabled) return
    }

    const messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: it never throws, and a failed indicator never costs
    // the reply. Started here but awaited only after the LLM call, so it
    // runs alongside the knowledge lookup and the LLM instead of before.
    const typing = inboundMessageId
      ? showTypingIndicator(db, accountId, inboundMessageId)
      : Promise.resolve()

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(messages),
    )

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })

    const { text, handoff, usage } = await generateReply({
      config,
      systemPrompt,
      messages,
    }).finally(() => typing)

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    if (handoff || !text) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent.
      const summary = buildHandoffSummary({
        messages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
        .eq('id', conversationId)
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (config.handoffAgentId) {
        await db
          .from('conversations')
          .update({ assigned_agent_id: config.handoffAgentId })
          .eq('id', conversationId)
          .is('assigned_agent_id', null)
      }
      // Tell the team a customer is waiting for a person.
      await notifyHandoff(db, { accountId, conversationId, source: 'ai', detail: summary })
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) return

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      // Models write Markdown **bold**; WhatsApp shows that literally.
      text: markdownToWhatsApp(text),
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * True when the newest message in the thread — from anyone: customer,
 * agent, automation — is not the inbound we were asked to answer.
 */
async function hasNewerMessage(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/** How long the bot must have been quiet in a chat before its reply
 *  budget there starts over. */
export const AI_CAP_RESET_MS = 12 * 60 * 60 * 1000

/**
 * Reset the chat's bot-reply count when the bot's last reply there is
 * older than AI_CAP_RESET_MS. Returns true when the count was reset.
 */
async function resetCapIfQuiet(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('ai_generated', true)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) return false
  const last = (data?.[0] as { created_at?: string } | undefined)?.created_at
  if (last && Date.now() - new Date(last).getTime() < AI_CAP_RESET_MS) return false
  const { error: upErr } = await db
    .from('conversations')
    .update({ ai_reply_count: 0 })
    .eq('id', conversationId)
  return !upErr
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}
