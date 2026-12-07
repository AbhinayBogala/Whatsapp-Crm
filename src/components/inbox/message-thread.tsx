"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { usePresence } from "@/hooks/use-presence";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
  InteractiveMessagePayload,
  ConversationNote,
  ProductMessagePayload,
} from "@/types";
import { NoteBubble } from "./note-composer";
import { SnoozeMenu } from "./snooze-menu";
import { ScheduledMessages } from "./scheduled-messages";
import { StarredDialog } from "./starred-dialog";
import { commercePreviewText } from "@/lib/commerce/catalog";
import { isSnoozed } from "@/lib/conversations/snooze";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  PanelRightOpen,
  PanelRightClose,
  Trash2,
  AlarmClock,
  Star,
  Loader2 as LoaderIcon,
  X as CloseIcon,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { format, isToday, isYesterday, differenceInHours } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MessageBubble, type MessageSender } from "./message-bubble";
import { MessageActions } from "./message-actions";
import { MediaLightbox } from "./media-lightbox";
import { collectMediaGallery } from "@/lib/media/gallery";
import {
  MessageComposer,
  CHAT_MEDIA_BUCKET,
  type SendMediaPayload,
} from "./message-composer";
import { deleteAccountMedia } from "@/lib/storage/upload-media";
import { TemplatePicker } from "./template-picker";
import { AiThreadBanner } from "./ai-thread-banner";
import { buildReplyPreview } from "./reply-quote";
import {
  renderTemplateBody,
  templateHeaderMediaUrl,
} from "@/lib/whatsapp/template-body";
import {
  matchMessageTemplate,
  templateNamesInMessages,
} from "@/lib/whatsapp/template-message-view";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { resolveAssignmentResult } from "@/lib/inbox/assignment";
import {
  businessReactionOn,
  withBusinessReaction,
} from "@/lib/inbox/business-reaction";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  confirmedSendUpdate,
  isTempMessage,
  newTempMessageId,
} from "@/lib/inbox/optimistic-messages";

const MESSAGE_PAGE_SIZE = 200;

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (messages: Message[], conversationId: string) => void;
  onOlderMessagesLoaded?: (messages: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  /**
   * Fired after the conversation row has been deleted server-side, so
   * the page can drop it from the list and close the thread. The delete
   * button (owner-only) is only rendered when this is provided.
   */
  onDeleted?: (conversationId: string) => void;
  /** Snoozed / un-snoozed from the header (migration 065). */
  onSnoozeChange?: (conversationId: string, snoozedUntil: string | null) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
}

function formatDateSeparator(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "MMMM d, yyyy");
}

type TimelineItem =
  | { kind: "message"; message: Message }
  | { kind: "note"; note: ConversationNote };

/**
 * Messages plus private team notes, in time order and grouped by day.
 * Notes older than the oldest loaded message wait until older messages
 * are loaded, so they never appear out of context.
 */
function groupTimelineByDate(messages: Message[], notes: ConversationNote[]) {
  const oldest = messages[0]?.created_at;
  const items: TimelineItem[] = messages.map((m) => ({ kind: "message", message: m }));
  for (const note of notes) {
    if (oldest && note.created_at < oldest) continue;
    items.push({ kind: "note", note });
  }
  const at = (i: TimelineItem) => (i.kind === "message" ? i.message.created_at : i.note.created_at);
  // Stable: messages keep their order; notes slot in by time.
  items.sort((a, b) => new Date(at(a)).getTime() - new Date(at(b)).getTime());

  const groups: { date: string; items: TimelineItem[] }[] = [];
  let currentDate = "";
  for (const item of items) {
    const day = format(new Date(at(item)), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: at(item), items: [item] });
    } else {
      groups[groups.length - 1].items.push(item);
    }
  }
  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-background bg-[url('/inbox-doodle.svg')] bg-repeat";

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onOlderMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onAssignChange,
  onDeleted,
  onSnoozeChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  contactPanelOpen,
  onToggleContactPanel,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");

  const { user, isOwner, accountId } = useAuth();
  // Read receipts are sent on behalf of people who can reply.
  const canSendReceipts = useCan("send-messages");
  const { getPresence, getRow, now } = usePresence();
  const [loading, setLoading] = useState(false);
  // The chat whose messages are on screen. A refetch of the same chat
  // (tab back in focus, realtime reconnect, refresh button) happens
  // quietly, without the spinner, so the thread doesn't flash and jump.
  const shownConversationRef = useRef<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const scrollAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  // Is the reader at (or within a few lines of) the newest message?
  // True → the view follows new messages and layout changes. False →
  // they are reading older messages and the view is left where it is.
  const stickToBottomRef = useRef(true);
  const lastThreadRef = useRef<{ conversationId: string | undefined; lastMessageId: string | null }>({
    conversationId: undefined,
    lastMessageId: null,
  });
  const [olderPages, setOlderPages] = useState<{
    conversationId: string;
    hasOlder: boolean;
  } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profilesVersion, setProfilesVersion] = useState(0);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  const [sentTemplates, setSentTemplates] = useState<MessageTemplate[]>([]);
  const sentTemplateNames = useMemo(
    () => templateNamesInMessages(messages).join("\n"),
    [messages],
  );
  useEffect(() => {
    if (!sentTemplateNames) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_templates")
        .select("*")
        .in("name", sentTemplateNames.split("\n"));

      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch sent templates:", error);
        return;
      }
      setSentTemplates((data as MessageTemplate[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [sentTemplateNames]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  // Which attachment the media viewer is showing. Lives here rather than in
  // the bubble so the viewer can page through every image/video in the
  // thread (issue #373). Paired with the conversation it belongs to and read
  // back through that check below, so switching threads closes the viewer
  // without an effect racing the messages refetch.
  const [openMedia, setOpenMedia] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  // Profiles are bounded by RLS to rows the current user is allowed to
  // see — today that's just the current user, but the dropdown keeps the
  // shape ready for shared-team workspaces without a refactor.
  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("*")
      .order("full_name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error("Failed to fetch profiles:", error);
          return;
        }
        setProfiles((data as Profile[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [profilesVersion]);

  // Private team notes for this conversation (migration 065), kept live
  // so a teammate's note shows up without a refresh.
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const conversationIdForNotes = conversation?.id;
  useEffect(() => {
    if (!conversationIdForNotes) return;
    let cancelled = false;
    const supabase = createClient();
    void supabase
      .from("conversation_notes")
      .select("*")
      .eq("conversation_id", conversationIdForNotes)
      .order("created_at", { ascending: true })
      .limit(500)
      .then(({ data, error }) => {
        if (cancelled) return;
        // A missing table (migration 065 not applied) just means no notes.
        setNotes(error ? [] : ((data as ConversationNote[]) ?? []));
      });
    const channel = supabase
      .channel(`notes:${conversationIdForNotes}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversation_notes",
          filter: `conversation_id=eq.${conversationIdForNotes}`,
        },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const row = payload.new as ConversationNote;
            setNotes((prev) => (prev.some((n) => n.id === row.id) ? prev : [...prev, row]));
          } else if (payload.eventType === "DELETE") {
            const id = (payload.old as Partial<ConversationNote>).id;
            setNotes((prev) => prev.filter((n) => n.id !== id));
          }
        },
      )
      .subscribe();
    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [conversationIdForNotes, resyncToken]);

  // ---- Stars, translations, voice-to-text, send later (migration 066) ----
  const locale = useLocale();
  const tX = useTranslations("ChatExtras");
  const [starredIds, setStarredIds] = useState<Set<string>>(() => new Set());
  const [starredOpen, setStarredOpen] = useState(false);
  const [extras, setExtras] = useState<Record<string, MessageExtra>>({});
  const [scheduleDraft, setScheduleDraft] = useState<{ text: string; clear: () => void } | null>(null);

  useEffect(() => {
    if (!conversationIdForNotes || !user?.id) return;
    let cancelled = false;
    createClient()
      .from("starred_messages")
      .select("message_id")
      .eq("conversation_id", conversationIdForNotes)
      .then(({ data, error }) => {
        if (cancelled || error) return;
        setStarredIds(new Set((data ?? []).map((r: { message_id: string }) => r.message_id)));
      });
    return () => {
      cancelled = true;
    };
  }, [conversationIdForNotes, user?.id, resyncToken]);

  const dropExtra = useCallback((id: string) => {
    setExtras((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleToggleStar = useCallback(
    async (msg: Message) => {
      if (!user?.id || !accountId || !conversationIdForNotes) return;
      const wasStarred = starredIds.has(msg.id);
      const flip = (prev: Set<string>, on: boolean) => {
        const next = new Set(prev);
        if (on) next.add(msg.id);
        else next.delete(msg.id);
        return next;
      };
      setStarredIds((prev) => flip(prev, !wasStarred));
      const supabase = createClient();
      const { error } = wasStarred
        ? await supabase.from("starred_messages").delete().eq("message_id", msg.id).eq("user_id", user.id)
        : await supabase.from("starred_messages").insert({
            message_id: msg.id,
            user_id: user.id,
            account_id: accountId,
            conversation_id: conversationIdForNotes,
          });
      if (error) {
        setStarredIds((prev) => flip(prev, wasStarred));
        toast.error(tX("starFailed"));
      }
    },
    [user?.id, accountId, conversationIdForNotes, starredIds, tX],
  );

  const aiError = useCallback(
    (data: { code?: string; error?: string }, fallback: string) => {
      toast.error(data.code === "ai_not_configured" ? tX("aiNotConfigured") : data.error || fallback);
    },
    [tX],
  );

  const handleTranslate = useCallback(
    async (msg: Message) => {
      const text = msg.content_text?.trim();
      if (!text) return;
      setExtras((prev) => ({ ...prev, [msg.id]: { kind: "translation", loading: true } }));
      try {
        const res = await fetch("/api/ai/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, to: "agent", language: locale }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          aiError(data, tX("translateFailed"));
          dropExtra(msg.id);
          return;
        }
        setExtras((prev) => ({ ...prev, [msg.id]: { kind: "translation", text: String(data.translation ?? "") } }));
      } catch {
        toast.error(tX("aiUnreachable"));
        dropExtra(msg.id);
      }
    },
    [locale, aiError, dropExtra, tX],
  );

  const handleTranscribe = useCallback(
    async (msg: Message) => {
      setExtras((prev) => ({ ...prev, [msg.id]: { kind: "transcript", loading: true } }));
      try {
        const res = await fetch("/api/ai/transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: msg.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          aiError(data, tX("transcribeFailed"));
          dropExtra(msg.id);
          return;
        }
        const transcript = String(data.transcript ?? "").trim();
        if (!transcript) {
          toast.error(tX("transcribeEmpty"));
          dropExtra(msg.id);
          return;
        }
        dropExtra(msg.id);
        onUpdateMessage(msg.id, { transcript });
      } catch {
        toast.error(tX("aiUnreachable"));
        dropExtra(msg.id);
      }
    },
    [aiError, dropExtra, onUpdateMessage, tX],
  );

  // The agent's typed reply, into the customer's language.
  const handleTranslateDraft = useCallback(
    async (text: string): Promise<string | null> => {
      if (!conversationIdForNotes) return null;
      try {
        const res = await fetch("/api/ai/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, to: "customer", conversation_id: conversationIdForNotes }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          aiError(data, tX("translateFailed"));
          return null;
        }
        return String(data.translation ?? "").trim() || null;
      } catch {
        toast.error(tX("aiUnreachable"));
        return null;
      }
    },
    [conversationIdForNotes, aiError, tX],
  );

  // Starred list → scroll to that message and flash it.
  const jumpToMessage = useCallback(
    (messageId: string) => {
      const el = document.getElementById(`msg-${messageId}`);
      if (!el) {
        toast.info(tX("notLoaded"));
        return;
      }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("animate-pulse");
      window.setTimeout(() => el.classList.remove("animate-pulse"), 1600);
    },
    [tX],
  );

  const footerFor = (msg: Message, isAgentMsg: boolean) => {
    const extra = extras[msg.id];
    const blocks: ReactNode[] = [];
    if (msg.content_type === "audio" && !isTempMessage(msg)) {
      if (msg.transcript) {
        blocks.push(<ExtraBox key="t" label={tX("transcriptLabel")} text={msg.transcript} />);
      } else if (extra?.kind === "transcript") {
        blocks.push(<ExtraBox key="t" label={tX("transcribing")} loading />);
      } else {
        blocks.push(
          <button
            key="t"
            type="button"
            onClick={() => void handleTranscribe(msg)}
            className="text-[11px] font-medium text-primary hover:underline"
          >
            {tX("voiceToText")}
          </button>,
        );
      }
    }
    if (extra?.kind === "translation") {
      blocks.push(
        <ExtraBox
          key="tr"
          label={extra.loading ? tX("translating") : tX("translationLabel")}
          text={extra.text}
          loading={extra.loading}
          onClose={() => dropExtra(msg.id)}
          closeLabel={tX("hide")}
        />,
      );
    }
    if (blocks.length === 0) return null;
    return (
      <div className={cn("mt-1 flex flex-col gap-1", isAgentMsg ? "items-end" : "items-start")}>{blocks}</div>
    );
  };

  // 24-hour session timer
  const sessionInfo = useMemo(() => {
    if (!messages.length) return { expired: false, remaining: "" };

    // Find last customer message
    const lastCustomerMsg = [...messages]
      .reverse()
      .find((m) => m.sender_type === "customer");

    if (!lastCustomerMsg) return { expired: true, remaining: tTimer("noCustomerMessages") };

    const hoursSince = differenceInHours(new Date(), new Date(lastCustomerMsg.created_at));
    const expired = hoursSince >= 24;

    if (expired) {
      return { expired: true, remaining: tTimer("expired") };
    }

    const hoursLeft = 24 - hoursSince;
    const remaining =
      hoursLeft >= 1
        ? tTimer("xhRemaining", { hours: Math.floor(hoursLeft) })
        : tTimer("xmRemaining", { minutes: Math.floor(hoursLeft * 60) });

    return { expired, remaining };
  }, [messages, tTimer]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;
  const hasUnread = (conversation?.unread_count ?? 0) > 0;
  const hasOlderMessages =
    !!olderPages && olderPages.conversationId === conversationId && olderPages.hasOlder;

  const mediaMessageId =
    openMedia && openMedia.conversationId === conversationId
      ? openMedia.messageId
      : null;
  const handleMediaChange = useCallback(
    (messageId: string | null) => {
      setOpenMedia(
        messageId && conversationId ? { conversationId, messageId } : null,
      );
    },
    [conversationId],
  );

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip hasUnread, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;

    const quiet = shownConversationRef.current === conversationId;
    (async () => {
      if (!quiet) setLoading(true);

      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch messages:", error);
      } else {
        const newestPage = ((data ?? []) as Message[]).slice().reverse();
        // A quiet refetch keeps what is known about older pages, so the
        // "load older" state of a thread scrolled back doesn't reset.
        if (!quiet) {
          setOlderPages({
            conversationId,
            hasOlder: newestPage.length === MESSAGE_PAGE_SIZE,
          });
        }
        onMessagesLoadedRef.current(newestPage, conversationId);
        shownConversationRef.current = conversationId;
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus —
    // realtime is best-effort and any message events sent while the WS
    // was disconnected or throttled are otherwise lost.
  }, [conversationId, resyncToken]);

  const loadOlderMessages = useCallback(async () => {
    const oldest = messages.find((m) => !isTempMessage(m));
    if (!conversationId || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const { data, error } = await createClient()
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .lte("created_at", oldest.created_at)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);
      if (error) {
        console.error("Failed to fetch older messages:", error);
        toast.error(t("loadOlderFailed"));
        return;
      }
      const olderPage = ((data ?? []) as Message[]).slice().reverse();
      setOlderPages({
        conversationId,
        hasOlder: olderPage.length === MESSAGE_PAGE_SIZE,
      });
      const knownIds = new Set(messages.map((m) => m.id));
      const el = scrollRef.current;
      if (el && olderPage.some((m) => !knownIds.has(m.id))) {
        scrollAnchorRef.current = {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
        };
      }
      onOlderMessagesLoaded?.(olderPage);
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadingOlder, messages, onOlderMessagesLoaded, t]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_reactions")
        .select("*")
        .eq("conversation_id", conversationId);
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      setReactions((data as MessageReaction[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  // Clear any in-progress reply draft when the active conversation changes —
  // a quote pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
    // Blue ticks on the customer's phone, if the business has read
    // receipts on (the server checks). Best-effort.
    if (canSendReceipts) {
      void fetch("/api/inbox/read-receipt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId }),
      }).catch(() => undefined);
    }
  }, [conversationId, hasUnread, canSendReceipts]);

  // Track whether the reader is at the bottom. Layout changes do not
  // fire a scroll event, so this still holds the pre-change answer when
  // the area is resized — which is exactly what the observer below needs.
  //
  // Only the reader moving up lets go of the bottom. When content grows
  // under them (an image or sticker finishing loading, a card filling in)
  // the browser can fire a scroll event while the newest message is
  // briefly out of view; that must not count as "scrolled up", or the
  // chat would open halfway down.
  // A move while the content changed size is the layout, not the reader.
  const lastScrollRef = useRef({ top: 0, height: 0 });
  const handleThreadScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const last = lastScrollRef.current;
    if (atBottom) stickToBottomRef.current = true;
    else if (el.scrollHeight === last.height && el.scrollTop < last.top - 2) stickToBottomRef.current = false;
    lastScrollRef.current = { top: el.scrollTop, height: el.scrollHeight };
  }, []);

  // Keep the newest message in view when messages change — but only
  // when that is what the reader wants.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const last = messages[messages.length - 1];
    const previous = lastThreadRef.current;
    const switchedThread = previous.conversationId !== conversationId;
    if (switchedThread) stickToBottomRef.current = true;
    const newestChanged = (last?.id ?? null) !== previous.lastMessageId;
    lastThreadRef.current = {
      conversationId,
      lastMessageId: last?.id ?? null,
    };

    // Older messages were prepended: hold the reader's place.
    const anchor = scrollAnchorRef.current;
    scrollAnchorRef.current = null;
    if (anchor) {
      el.scrollTop = el.scrollHeight - anchor.scrollHeight + anchor.scrollTop;
      return;
    }

    // Go to the bottom when a thread is opened, when the reader is
    // already there, or when they have just sent a message themselves.
    // Someone scrolled up reading history stays put when a customer
    // message or a delivery tick arrives.
    const sentByMe = newestChanged && last?.sender_type === "agent";
    if (switchedThread || stickToBottomRef.current || sentByMe) {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    }
  }, [messages, conversationId, loading, notes.length]);

  // The message area shares its column with the AI banner and the
  // composer. When either appears or grows (the "AI assistant is paused
  // here" banner, a reply quote, a taller composer) the area gets
  // shorter and the browser keeps its scroll offset — so the newest
  // message slides out of view underneath. Re-pin to the bottom on any
  // size change, but only for a reader who was at the bottom.
  const threadReady = !!conversation && !!contact;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    observer.observe(el);
    // Also watch the content: it grows when the chat replaces the
    // loading spinner, when notes arrive, and when images finish loading.
    if (scrollContentRef.current) observer.observe(scrollContentRef.current);
    return () => observer.disconnect();
    // threadReady: until the conversation and contact have loaded this
    // component shows a placeholder with no message area, so there is
    // nothing to watch yet. Without it the chat was never watched after a
    // page load, and every image or card that loaded pushed it up.
  }, [conversationId, threadReady]);

  const handleSend = useCallback(
    async (text: string, replyToId?: string) => {
      if (!conversation) return;

      const tempId = newTempMessageId();

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(t("sendFailed", { reason }));
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, confirmedSendUpdate(payload));
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, user?.id]
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload) => {
      if (!conversation) return;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || t("documentFallback")
          : payload.caption;

      const tempId = newTempMessageId();
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: payload.kind,
            media_url: payload.mediaUrl,
            content_text: contentText,
            filename: payload.filename,
            reply_to_message_id: payload.replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send media:", reason);
          toast.error(t("sendFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          // The upload never reached the recipient — GC the orphaned
          // object rather than leaving it in the public bucket forever.
          void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
          return;
        }

        onUpdateMessage(tempId, confirmedSendUpdate(data));
      } catch (err) {
        console.error("Failed to send media:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
        void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, user?.id],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string) => {
      if (!conversation) return;

      const tempId = newTempMessageId();
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          toast.error(t("sendFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, confirmedSendUpdate(data));
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, user?.id],
  );

  const handleSendProduct = useCallback(
    async (payload: ProductMessagePayload) => {
      if (!conversation) return;
      const tempId = newTempMessageId();
      onNewMessage({
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: "product",
        content_text: commercePreviewText(payload),
        commerce_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
      });
      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "product",
            product_payload: payload,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          toast.error(t("sendFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }
        onUpdateMessage(tempId, confirmedSendUpdate(data));
      } catch (err) {
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, user?.id],
  );

  const handleSaveNote = useCallback(
    async (body: string): Promise<boolean> => {
      if (!conversation) return false;
      try {
        const res = await fetch(`/api/conversations/${conversation.id}/notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.note) {
          toast.error(data?.error || `HTTP ${res.status}`);
          return false;
        }
        const note = data.note as ConversationNote;
        setNotes((prev) => (prev.some((n) => n.id === note.id) ? prev : [...prev, note]));
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("networkError"));
        return false;
      }
    },
    [conversation, t],
  );

  const handleDeleteNote = useCallback(async (noteId: string) => {
    const supabase = createClient();
    const { error } = await supabase.from("conversation_notes").delete().eq("id", noteId);
    if (error) {
      toast.error(error.message);
      return;
    }
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
  }, []);

  const handleSnooze = useCallback(
    async (until: Date | null) => {
      if (!conversation) return;
      const supabase = createClient();
      const snoozedUntil = until ? until.toISOString() : null;
      const { error } = await supabase
        .from("conversations")
        .update({ snoozed_until: snoozedUntil, snoozed_by: until ? (user?.id ?? null) : null })
        .eq("id", conversation.id);
      if (error) {
        toast.error(error.message);
        return;
      }
      onSnoozeChange?.(conversation.id, snoozedUntil);
      if (until) toast.success(t("snoozedToast", { time: format(until, "EEE p") }));
    },
    [conversation, onSnoozeChange, t, user?.id],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      const supabase = createClient();
      await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversation.id);

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange]
  );

  // Owner-only, permanent. Messages, reactions and notifications go with
  // the row via ON DELETE CASCADE. `.select("id")` is what tells a real
  // delete apart from an RLS no-op: a non-owner's DELETE succeeds with
  // zero rows rather than erroring (migration 061).
  const handleDelete = useCallback(async () => {
    if (!conversation || !onDeleted) return;
    setDeleting(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("conversations")
        .delete()
        .eq("id", conversation.id)
        .select("id");

      if (error || !data || data.length === 0) {
        if (error) console.error("Failed to delete conversation:", error);
        toast.error(t("deleteChatFailed"));
        return;
      }

      setDeleteOpen(false);
      onDeleted(conversation.id);
    } finally {
      setDeleting(false);
    }
  }, [conversation, onDeleted, t]);

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = newTempMessageId();

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: "template",
        content_text: renderedBody,
        media_url: templateHeaderMediaUrl(template) ?? undefined,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(t("sendTemplateFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, confirmedSendUpdate(payload));
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendTemplateFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, user?.id],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Images + videos in the thread, in order — the set the media viewer
  // pages through with ← / →.
  const mediaGallery = useMemo(() => collectMediaGallery(messages), [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName =
    contact?.name || (contact ? contactHandle(contact) : "") || t("customer");

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? t("you") : contactDisplayName;
    },
    [contactDisplayName, t],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor, tQuote],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversation) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error(t("waitForSending"));
        return;
      }

      const convId = conversation.id;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        return withBusinessReaction(prev, {
          messageId,
          conversationId: convId,
          userId,
          emoji,
          now: new Date(),
        });
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("reactionFailed", { reason }));
        setReactions(snapshot);
      }
    },
    [conversation, user?.id, t],
  );

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const supabase = createClient();
      const { data, error } = await supabase
        .from("conversations")
        .update({ assigned_agent_id: agentId })
        .eq("id", conversation.id)
        .select("assigned_agent_id")
        .single();

      if (error) {
        console.error("Failed to update assignment:", error);
        toast.error(t("assignmentUpdateFailed"));
        return;
      }

      const { assignedAgentId, rejected } = resolveAssignmentResult(
        agentId,
        data?.assigned_agent_id,
      );
      if (rejected) {
        toast.error(t("assigneeNoLongerMember"));
        setProfilesVersion((v) => v + 1);
      }

      onAssignChange(conversation.id, assignedAgentId);
    },
    [conversation, onAssignChange, t],
  );

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  const messageGroups = groupTimelineByDate(messages, notes);
  const nameOf = (userId: string | null) =>
    profiles.find((p) => p.user_id === userId)?.full_name || t("unknown");
  const memberNames = profiles.map((p) => p.full_name).filter((n): n is string => !!n);
  const snoozed = isSnoozed(conversation);
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  // Who sent each outbound message: the AI agent, an automation / flow,
  // or a teammate. Human names are only worth showing on a shared
  // account — on a solo account every manual reply is the same person.
  // The key identifies the sender so a run of consecutive messages from
  // the same one is labelled once, on its first bubble.
  const showTeammateNames = profiles.length > 1;
  const senderOf = (msg: Message): (MessageSender & { key: string }) | null => {
    if (msg.ai_generated) return { kind: "ai", key: "ai" };
    if (msg.sender_type === "bot") return { kind: "automation", key: "automation" };
    if (msg.sender_type !== "agent" || !msg.sender_id || !showTeammateNames) {
      return null;
    }
    if (msg.sender_id === user?.id) return { kind: "me", key: msg.sender_id };
    const name = profiles.find((p) => p.user_id === msg.sender_id)?.full_name;
    return name ? { kind: "member", name, key: msg.sender_id } : null;
  };
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("assigned"))
    : t("assign");

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div className={cn("flex min-w-0 flex-1 flex-col", DOODLE_BG_CLASSES)}>
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      {/* One row on every screen: name and number on two lines at the
          left (cut short with "…" when long), the buttons beside them. */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-2 py-2.5 sm:px-4 sm:py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="-mr-1 flex h-9 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1 lg:flex-initial">
            <h2 className="truncate text-sm font-semibold leading-tight text-foreground" title={displayName}>{displayName}</h2>
            <p className="truncate text-xs leading-tight text-muted-foreground">
              {/^\d{7,15}$/.test(contactHandle(contact))
                ? `+${contactHandle(contact)}`
                : contactHandle(contact)}
            </p>
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden shrink-0 gap-1 border-border text-[10px] lg:inline-flex",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 sm:gap-2">
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label={t("refreshConversation")}
              title={t("refresh")}
              className={cn(
                // Phones/tablets use the refresh button in the top bar.
                "hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60 lg:inline-flex",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}


          {/* Laptop: snooze and starred messages up here. Phones have
              them beside the AI button in the composer. */}
          <SnoozeMenu
            snoozedUntil={conversation.snoozed_until}
            onSnooze={handleSnooze}
            className="hidden lg:inline-flex"
          />
          <button
            type="button"
            onClick={() => setStarredOpen(true)}
            aria-label={tX("starredTitle")}
            title={tX("starredTitle")}
            className="hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:inline-flex"
          >
            <Star className="h-3.5 w-3.5" />
          </button>

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  currentStatus?.color ?? "text-muted-foreground"
                )}>
                {currentStatus ? t(`status${currentStatus.label}`) : t("status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {t(`status${opt.label}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                assignedAgentId ? "text-primary" : "text-muted-foreground"
              )}
            >
              <UserPlus className="h-3 w-3" />
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  const presence = getPresence(p.user_id);
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => handleAssignChange(p.user_id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <PresenceDot
                        status={presence}
                        label={presenceLabel(
                          presence,
                          getRow(p.user_id)?.last_seen_at ?? null,
                          now
                        )}
                        className="mr-2"
                      />
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("me") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Delete chat — account owner only. */}
          {isOwner && onDeleted && (
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              aria-label={t("deleteChat")}
              title={t("deleteChat")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!deleting) setDeleteOpen(open);
        }}
      >
        <DialogContent className="border-border bg-popover sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">
              {t("deleteChatTitle")}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t("deleteChatDesc", { name: displayName })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleting}
              className="border-border text-muted-foreground"
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleting}
            >
              <Trash2 className="h-4 w-4" />
              {deleting ? t("deleting") : t("deleteChatConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {snoozed && (
        <div className="flex items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-300">
          <AlarmClock className="h-3.5 w-3.5" />
          <span>{t("snoozedBanner", { time: format(new Date(conversation.snoozed_until!), "EEE, MMM d · p") })}</span>
          <button
            type="button"
            onClick={() => void handleSnooze(null)}
            className="font-semibold underline-offset-2 hover:underline"
          >
            {t("unsnooze")}
          </button>
        </div>
      )}

      {/* Messages Area */}
      <div
        ref={scrollRef}
        onScroll={handleThreadScroll}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain px-4 py-4 [overflow-anchor:none]"
      >
        {/* Wrapper so the content's own height can be watched (see the
            ResizeObserver above): the chat renders after the spinner,
            notes and images load late, and each can push the newest
            message out of view. */}
        <div ref={scrollContentRef}>
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hasOlderMessages && onOlderMessagesLoaded && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlder}
                >
                  {loadingOlder ? t("loadingOlder") : t("loadOlder")}
                </Button>
              </div>
            )}
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-muted px-3 py-1 text-[10px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t)}
                  </span>
                </div>
                {/* Messages */}
                <div className="space-y-2">
                  {group.items.map((item, index) => {
                    if (item.kind === "note") {
                      const note = item.note;
                      return (
                        <NoteBubble
                          key={`note-${note.id}`}
                          body={note.body}
                          authorName={note.author_id === user?.id ? t("you") : nameOf(note.author_id)}
                          time={format(new Date(note.created_at), "p")}
                          canDelete={note.author_id === user?.id}
                          onDelete={() => void handleDeleteNote(note.id)}
                          memberNames={memberNames}
                          mentionsMe={!!user?.id && (note.mentions ?? []).includes(user.id)}
                        />
                      );
                    }
                    const msg = item.message;
                    const sender = senderOf(msg);
                    // Previous MESSAGE in this day (notes don't break a run).
                    let prev: Message | null = null;
                    for (let j = index - 1; j >= 0; j--) {
                      const candidate = group.items[j];
                      if (candidate.kind === "message") {
                        prev = candidate.message;
                        break;
                      }
                    }
                    const startsRun =
                      !!sender && (prev ? senderOf(prev)?.key : null) !== sender.key;
                    const parent = msg.reply_to_message_id
                      ? messagesById.get(msg.reply_to_message_id)
                      : null;
                    const reply = parent
                      ? {
                          authorLabel:
                            parent.sender_type === "agent" || parent.sender_type === "bot"
                              ? t("me") 
                              : contact?.name || contact?.phone || t("unknown"),
                          preview: buildReplyPreview(parent, tQuote),
                        }
                      : null;
                    const msgReactions = reactionsByMessageId.get(msg.id);
                    // Toggle is computed at the call site — no extra hook.
                    const handlePillToggle = (emoji: string) => {
                      const current = businessReactionOn(msgReactions, msg.id);
                      const next = current?.emoji === emoji ? "" : emoji;
                      void postReaction(msg.id, next);
                    };
                    return (
                      <MessageActions
                        key={msg.id}
                        message={msg}
                        onReply={() => handleStartReply(msg)}
                        onReact={(emoji) => {
                          if (emoji) void postReaction(msg.id, emoji);
                        }}
                        starred={starredIds.has(msg.id)}
                        onToggleStar={isTempMessage(msg) ? undefined : () => void handleToggleStar(msg)}
                        onTranslate={
                          msg.sender_type === "customer" && msg.content_text?.trim()
                            ? () => void handleTranslate(msg)
                            : undefined
                        }
                        onTranscribe={
                          msg.content_type === "audio" && !msg.transcript && !isTempMessage(msg)
                            ? () => void handleTranscribe(msg)
                            : undefined
                        }
                        footer={footerFor(msg, msg.sender_type === "agent" || msg.sender_type === "bot")}
                      >
                        <MessageBubble
                          message={msg}
                          template={
                            msg.content_type === "template"
                              ? matchMessageTemplate(msg, sentTemplates)
                              : null
                          }
                          reply={reply}
                          sender={startsRun ? sender : null}
                          reactions={msgReactions}
                          onToggleReaction={handlePillToggle}
                          onOpenMedia={handleMediaChange}
                        />
                      </MessageActions>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* AI auto-reply banner — take over an active bot, or resume it
          after a handoff. Renders nothing unless the account has
          auto-reply configured. */}
      <AiThreadBanner
        conversationId={conversation.id}
        disabled={conversation.ai_autoreply_disabled ?? false}
        handoffSummary={conversation.ai_handoff_summary}
        assignedAgentId={assignedAgentId}
        currentUserId={user?.id}
        onChange={(patch) => {
          if ("assigned_agent_id" in patch) {
            onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
          }
        }}
      />

      {/* Messages waiting to be sent later, and the "send later" dialog. */}
      <ScheduledMessages
        conversationId={conversation.id}
        accountId={accountId}
        userId={user?.id ?? null}
        resyncToken={resyncToken}
        draft={scheduleDraft}
        onDraftHandled={() => setScheduleDraft(null)}
      />

      {/* Composer */}
      <MessageComposer
        onScheduleMessage={(text, clear) => setScheduleDraft({ text, clear })}
        onTranslateDraft={handleTranslateDraft}
        snoozedUntil={conversation.snoozed_until}
        onSnooze={handleSnooze}
        onOpenStarred={() => setStarredOpen(true)}
        conversationId={conversation.id}
        sessionExpired={sessionInfo.expired}
        sessionRemaining={sessionInfo.remaining}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onSendInteractive={handleSendInteractive}
        onSendProduct={handleSendProduct}
        onSaveNote={handleSaveNote}
        noteMembers={profiles
          .filter((p) => p.user_id !== user?.id)
          .map((p) => ({ user_id: p.user_id, full_name: p.full_name ?? null }))}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
      />

      <StarredDialog
        conversationId={conversation.id}
        open={starredOpen}
        onOpenChange={setStarredOpen}
        onJump={jumpToMessage}
        contactLabel={contactDisplayName}
      />

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />

      {/* Full-size viewer for the thread's images/videos. Renders nothing
          until a bubble opens it. */}
      <MediaLightbox
        items={mediaGallery}
        activeId={mediaMessageId}
        onActiveIdChange={handleMediaChange}
        contactLabel={contactDisplayName}
      />
    </div>
  );
}

interface MessageExtra {
  kind: "translation" | "transcript";
  text?: string;
  loading?: boolean;
}

/** A translation or transcript shown under a message bubble. */
function ExtraBox({
  label,
  text,
  loading,
  onClose,
  closeLabel,
}: {
  label: string;
  text?: string;
  loading?: boolean;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="max-w-full rounded-lg border border-border bg-card/95 px-2.5 py-1.5 text-xs shadow-sm">
      <div className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {loading && <LoaderIcon className="h-3 w-3 animate-spin" />}
        <span>{label}</span>
        {onClose && !loading && (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="ml-auto rounded p-0.5 hover:bg-muted hover:text-foreground"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        )}
      </div>
      {text && <p className="whitespace-pre-wrap break-words text-foreground">{text}</p>}
    </div>
  );
}
