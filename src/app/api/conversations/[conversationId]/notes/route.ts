import { NextResponse, after } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { extractMentionIds } from '@/lib/notes/mentions'
import { sendPushToUsers } from '@/lib/push/inbound'

type Params = { params: Promise<{ conversationId: string }> }

const MAX_NOTE_LENGTH = 4000

/**
 * POST /api/conversations/[conversationId]/notes  (agent+)
 *
 * Add a private team note to a conversation. The customer never sees
 * it. Teammates @mentioned in the text ("@Full Name") get a notification
 * in the bell and, if they turned it on, a phone push.
 *
 * Body: { body: string }
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`notes:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { conversationId } = await params
    const payload = await request.json().catch(() => null)
    const body = typeof payload?.body === 'string' ? payload.body.trim() : ''
    if (!body) {
      return NextResponse.json({ error: 'Write a note first.' }, { status: 400 })
    }
    if (body.length > MAX_NOTE_LENGTH) {
      return NextResponse.json(
        { error: `Notes can be at most ${MAX_NOTE_LENGTH} characters.` },
        { status: 400 },
      )
    }

    const [{ data: conv }, { data: members }] = await Promise.all([
      supabase
        .from('conversations')
        .select('id, contact_id, contact:contacts(name, phone)')
        .eq('id', conversationId)
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase.from('profiles').select('user_id, full_name').eq('account_id', accountId),
    ])
    if (!conv) {
      return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 })
    }

    // Mentions come from the text and this team's member list only, and
    // never notify the author.
    const mentions = extractMentionIds(body, members ?? []).filter((id) => id !== userId)

    const { data: note, error } = await supabase
      .from('conversation_notes')
      .insert({
        account_id: accountId,
        conversation_id: conversationId,
        author_id: userId,
        body,
        mentions,
      })
      .select('*')
      .single()
    if (error || !note) {
      console.error('[notes] insert failed:', error?.message)
      return NextResponse.json(
        { error: 'Could not save the note. Is migration 065 applied?' },
        { status: 500 },
      )
    }

    if (mentions.length > 0) {
      const authorName =
        (members ?? []).find((m) => m.user_id === userId)?.full_name?.trim() || 'A teammate'
      const contact = (conv as { contact?: { name?: string | null; phone?: string | null } | null })
        .contact
      const who = contact?.name?.trim() || contact?.phone || 'a contact'
      const title = `${authorName} mentioned you`
      const preview = body.length > 140 ? `${body.slice(0, 139)}…` : body
      const notifBody = `In the chat with ${who}: ${preview}`

      // Notifications have no client INSERT policy; the service role
      // writes them, scoped to the mentioned members of this account.
      const db = supabaseAdmin()
      const { error: notifyError } = await db.from('notifications').insert(
        mentions.map((id) => ({
          account_id: accountId,
          user_id: id,
          type: 'mention',
          conversation_id: conversationId,
          contact_id: (conv as { contact_id?: string | null }).contact_id ?? null,
          actor_user_id: userId,
          title,
          body: notifBody,
        })),
      )
      if (notifyError) console.error('[notes] mention notify failed:', notifyError.message)

      after(() =>
        sendPushToUsers(db, {
          accountId,
          userIds: mentions,
          payload: {
            title,
            body: notifBody,
            url: `/inbox?c=${conversationId}`,
            tag: `note-${note.id}`,
            conversationId,
            timestamp: Date.now(),
          },
        }),
      )
    }

    return NextResponse.json({ note })
  } catch (error) {
    console.error('Error in notes POST:', error)
    return toErrorResponse(error)
  }
}
