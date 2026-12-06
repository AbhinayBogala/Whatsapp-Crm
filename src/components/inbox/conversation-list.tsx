"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import { applyInboxFilter, type InboxFilter } from "@/lib/inbox/inbox-filters";
import {
  formatChatNumber,
  parseChatNumber,
  phoneSearchDigits,
} from "@/lib/inbox/start-chat";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus, Tag } from "@/types";
import {
  Search,
  ChevronDown,
  X,
  RefreshCw,
  AlarmClock,
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Check,
  Pin,
  Trash2,
  Loader2,
  MessageCirclePlus,
} from "lucide-react";
import { toast } from "sonner";
import { isSnoozed } from "@/lib/conversations/snooze";
import {
  isArchived,
  isMuted,
  isPinned,
  muteUntil,
  sortPinnedFirst,
  type MuteOption,
  type PrefsMap,
} from "@/lib/conversations/prefs";
import * as chatActions from "@/lib/inbox/chat-actions";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SwipeActions, type SwipeAction } from "./swipe-actions";
import { SelectionBar } from "./selection-bar";
import { useLocale, useTranslations } from "next-intl";
import { formatListTime } from "@/lib/inbox/format-time";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
  initialFilter?: InboxFilter;
  /** Manual refresh — the parent bumps `resyncToken`, which refetches
   *  this list and the open thread. */
  onRefresh?: () => void;
  /** Apply a change made from the list (archive, status…) to the parent's copy. */
  onPatchConversations?: (ids: string[], patch: Partial<Conversation>) => void;
  /** Drop deleted chats from the parent's copy. */
  onRemoveConversations?: (ids: string[]) => void;
}

/** Tabs under the search box; the rest of the filters live in "More". */
const TAB_FILTERS: InboxFilter[] = ["all", "unread", "archived"];

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};


export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  initialFilter = "all",
  onRefresh,
  onPatchConversations,
  onRemoveConversations,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const tA = useTranslations("ChatActions");
  const { user, isOwner, accountId } = useAuth();
  const userId = user?.id ?? null;
  
  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: t("filterWaiting"), value: "waiting" },
    { label: t("filterUnassigned"), value: "unassigned" },
    { label: t("filterExpiring"), value: "expiring" },
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
    { label: t("filterSnoozed"), value: "snoozed" },
  ], [t]);

  const [search, setSearch] = useState("");
  const canSend = useCan("send-messages");
  const [startingChat, setStartingChat] = useState(false);
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [loading, setLoading] = useState(true);
  // Spin state for the refresh button; cleared when the refetch it
  // triggered (via resyncToken) settles.
  const [refreshing, setRefreshing] = useState(false);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  // This teammate's own pins and mutes (migration 066).
  const [prefs, setPrefs] = useState<PrefsMap>(() => new Map());
  // Long-press selection, the one swiped-open row, and the delete prompt.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [swipeOpenId, setSwipeOpenId] = useState<string | null>(null);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [teammates, setTeammates] = useState<{ user_id: string; full_name: string | null }[]>([]);
  const selectionMode = selected.size > 0;

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        setRefreshing(false);
        return;
      }

      onConversationsLoadedRef.current(normalizeConversations(data ?? []));
      setLoading(false);
      setRefreshing(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Pins and mutes are per teammate; refetched with the list.
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("conversation_user_prefs")
        .select("conversation_id, pinned_at, muted_until")
        .eq("user_id", userId);
      if (cancelled || error) return;
      const map: PrefsMap = new Map();
      for (const row of (data ?? []) as {
        conversation_id: string;
        pinned_at: string | null;
        muted_until: string | null;
      }[]) {
        map.set(row.conversation_id, { pinned_at: row.pinned_at, muted_until: row.muted_until });
      }
      setPrefs(map);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, resyncToken]);

  // Teammates for "Assign to" in the selection menu.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    supabase
      .from("profiles")
      .select("user_id, full_name")
      .order("full_name")
      .then(({ data }) => {
        if (!cancelled && data) setTeammates(data as { user_id: string; full_name: string | null }[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Esc leaves selection.
  useEffect(() => {
    if (!selectionMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectionMode]);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    let result = applyInboxFilter(conversations, filter, now);

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      // Typed a number? Compare digits only, so "+91 94811" finds a
      // stored "9194811…" (and a 10-digit number finds it with +91).
      const qDigits = /^[+\d\s().-]+$/.test(q) ? phoneSearchDigits(q) : "";
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        if (name.includes(q) || phone.includes(q) || lastMsg.includes(q)) return true;
        return qDigits.length >= 4 && phoneSearchDigits(phone).includes(qDigits);
      });
    }

    // Pinned chats on top, except in the archive.
    return filter === "archived" ? result : sortPinnedFirst(result, prefs);
  }, [conversations, filter, now, search, selectedTagIds, selectedCompany, prefs]);

  const tabCounts = useMemo(
    () => ({
      unread: applyInboxFilter(conversations, "unread", now).length,
      archived: conversations.filter(isArchived).length,
    }),
    [conversations, now],
  );

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  // A full phone number that isn't one of the chats: offer to start one,
  // like WhatsApp. No contact form: the number is the name until they reply.
  const chatNumber = useMemo(() => parseChatNumber(search), [search]);
  const showStartChat = useMemo(() => {
    if (!chatNumber || !canSend) return false;
    return !conversations.some(
      (c) => phoneSearchDigits(c.contact?.phone) === chatNumber,
    );
  }, [chatNumber, canSend, conversations]);

  const startChat = useCallback(async () => {
    if (!chatNumber || startingChat) return;
    setStartingChat(true);
    try {
      const res = await fetch("/api/inbox/start-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: chatNumber }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        conversation?: Conversation;
        error?: string;
      };
      if (!res.ok || !data.conversation) {
        toast.error(data.error || t("startChatFailed"));
        return;
      }
      const conv = data.conversation;
      // Put it in the list now; realtime would add it a moment later.
      onConversationsLoaded([conv, ...conversations.filter((c) => c.id !== conv.id)]);
      setSearch("");
      setFilter("all");
      onSelect(conv);
    } catch {
      toast.error(t("startChatFailed"));
    } finally {
      setStartingChat(false);
    }
  }, [chatNumber, startingChat, conversations, onConversationsLoaded, onSelect, t]);

  const moreFilterOptions = FILTER_OPTIONS.filter((o) => !TAB_FILTERS.includes(o.value));
  const activeMoreFilter = moreFilterOptions.find((o) => o.value === filter);

  // ---- Actions on one chat (swipe) or the selection ----------------
  const byId = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations]);

  const patchPrefs = useCallback(
    (ids: string[], patch: { pinned_at?: string | null; muted_until?: string | null }) => {
      setPrefs((prev) => {
        const next = new Map(prev);
        for (const id of ids) {
          const cur = next.get(id) ?? { pinned_at: null, muted_until: null };
          next.set(id, { ...cur, ...patch });
        }
        return next;
      });
    },
    [],
  );

  const run = useCallback(
    async (
      work: () => Promise<{ ok: boolean; error?: string }>,
      opts: { success?: string; clearSelection?: boolean } = {},
    ) => {
      setBusy(true);
      try {
        const res = await work();
        if (!res.ok) {
          toast.error(tA("failed", { error: res.error ?? "" }));
          return false;
        }
        if (opts.success) toast.success(opts.success);
        if (opts.clearSelection !== false) setSelected(new Set());
        return true;
      } finally {
        setBusy(false);
      }
    },
    [tA],
  );

  const archiveChats = useCallback(
    (ids: string[], archived: boolean) =>
      run(async () => {
        const supabase = createClient();
        const res = await chatActions.setArchived(supabase, ids, archived);
        if (res.ok) {
          onPatchConversations?.(ids, { archived_at: archived ? new Date().toISOString() : null });
        }
        return res;
      }, { success: archived ? tA("archivedToast", { count: ids.length }) : tA("unarchivedToast", { count: ids.length }) }),
    [run, onPatchConversations, tA],
  );

  const pinChats = useCallback(
    (ids: string[], pinned: boolean) =>
      run(async () => {
        if (!userId || !accountId) return { ok: false, error: tA("notSignedIn") };
        const res = await chatActions.setPinned(createClient(), { ids, pinned, userId, accountId });
        if (res.ok) patchPrefs(ids, { pinned_at: pinned ? new Date().toISOString() : null });
        return res;
      }),
    [run, userId, accountId, patchPrefs, tA],
  );

  const muteChats = useCallback(
    (ids: string[], option: MuteOption | null) =>
      run(async () => {
        if (!userId || !accountId) return { ok: false, error: tA("notSignedIn") };
        const until = option ? muteUntil(option) : null;
        const res = await chatActions.setMuted(createClient(), { ids, until, userId, accountId });
        if (res.ok) patchPrefs(ids, { muted_until: until });
        return res;
      }, { success: option ? tA("mutedToast", { count: ids.length }) : tA("unmutedToast", { count: ids.length }) }),
    [run, userId, accountId, patchPrefs, tA],
  );

  const confirmDelete = useCallback(async () => {
    const ids = deleteIds;
    if (!ids) return;
    await run(async () => {
      const res = await chatActions.deleteChats(createClient(), ids);
      if (!res.ok) return res;
      onRemoveConversations?.(res.deleted);
      return { ok: true };
    }, { success: tA("deletedToast", { count: ids.length }) });
    setDeleteIds(null);
  }, [deleteIds, run, onRemoveConversations, tA]);

  const selectedIds = useMemo(() => [...selected], [selected]);

  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const swipeActionsFor = (conv: Conversation): SwipeAction[] => {
    const muted = isMuted(prefs.get(conv.id), now);
    const archived = isArchived(conv);
    const list: SwipeAction[] = [
      {
        key: "mute",
        label: muted ? tA("unmute") : tA("mute"),
        icon: muted ? <Bell className="h-5 w-5" /> : <BellOff className="h-5 w-5" />,
        className: "bg-slate-500",
        // A swipe mutes until unmuted, like WhatsApp's "Always".
        onClick: () => void muteChats([conv.id], muted ? null : "always"),
      },
      {
        key: "archive",
        label: archived ? tA("unarchive") : tA("archive"),
        icon: archived ? <ArchiveRestore className="h-5 w-5" /> : <Archive className="h-5 w-5" />,
        className: "bg-sky-600",
        onClick: () => void archiveChats([conv.id], !archived),
      },
    ];
    if (isOwner) {
      list.push({
        key: "delete",
        label: tA("delete"),
        icon: <Trash2 className="h-5 w-5" />,
        className: "bg-red-600",
        onClick: () => setDeleteIds([conv.id]),
      });
    }
    return list;
  };

  const handleRefresh = useCallback(() => {
    if (refreshing || !onRefresh) return;
    setRefreshing(true);
    onRefresh();
  }, [refreshing, onRefresh]);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        {selectionMode ? (
          <SelectionBar
            count={selected.size}
            allSelected={filtered.length > 0 && filtered.every((c) => selected.has(c.id))}
            allPinned={selectedIds.every((id) => isPinned(prefs.get(id)))}
            allMuted={selectedIds.every((id) => isMuted(prefs.get(id), now))}
            allArchived={selectedIds.every((id) => !!byId.get(id)?.archived_at)}
            busy={busy}
            isOwner={isOwner}
            teammates={teammates}
            tags={tags}
            onCancel={() => setSelected(new Set())}
            onSelectAll={() =>
              setSelected((prev) =>
                filtered.every((c) => prev.has(c.id)) ? new Set() : new Set(filtered.map((c) => c.id)),
              )
            }
            onPin={(pinned) => void pinChats(selectedIds, pinned)}
            onMute={(option) => void muteChats(selectedIds, option)}
            onArchive={(archived) => void archiveChats(selectedIds, archived)}
            onMarkRead={() =>
              void run(async () => {
                const res = await chatActions.markRead(createClient(), selectedIds);
                if (res.ok) onPatchConversations?.(selectedIds, { unread_count: 0 });
                return res;
              })
            }
            onAssign={(agentId) =>
              void run(async () => {
                const res = await chatActions.assignTo(createClient(), selectedIds, agentId);
                if (res.ok) onPatchConversations?.(selectedIds, { assigned_agent_id: agentId ?? undefined });
                return res;
              }, { success: tA("assignedToast", { count: selectedIds.length }) })
            }
            onStatus={(status) =>
              void run(async () => {
                const res = await chatActions.setStatus(createClient(), selectedIds, status);
                if (res.ok) onPatchConversations?.(selectedIds, { status });
                return res;
              }, { success: tA("statusToast", { count: selectedIds.length }) })
            }
            onTag={(tagId) =>
              void run(
                () =>
                  chatActions.addTag(
                    createClient(),
                    [...new Set(selectedIds.map((id) => byId.get(id)?.contact_id).filter(Boolean) as string[])],
                    tagId,
                  ),
                { success: tA("taggedToast", { count: selectedIds.length }) },
              )
            }
            onSnooze={async (until) => {
              await run(async () => {
                const res = await chatActions.setSnooze(createClient(), selectedIds, until, userId);
                if (res.ok) {
                  onPatchConversations?.(selectedIds, {
                    snoozed_until: until ? until.toISOString() : null,
                    snoozed_by: until ? userId : null,
                  });
                }
                return res;
              }, { success: until ? tA("snoozedToast", { count: selectedIds.length }) : undefined });
            }}
            onDelete={() => setDeleteIds(selectedIds)}
          />
        ) : (
        <>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        {/* All / Unread / Archived tabs. */}
        <div role="tablist" className="flex gap-1.5">
          {TAB_FILTERS.map((value) => {
            const count = value === "unread" ? tabCounts.unread : value === "archived" ? tabCounts.archived : 0;
            const active = filter === value;
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(value)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {value === "archived" && <Archive className="h-3 w-3" />}
                {tA(`tab.${value}`)}
                {count > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-[10px] font-semibold",
                      active ? "bg-primary-foreground/20" : "bg-background",
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                activeMoreFilter ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
                {activeMoreFilter?.label ?? tA("moreFilters")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {moreFilterOptions.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {onRefresh && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              aria-label={t("refresh")}
              title={t("refresh")}
              className="ml-auto hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60 lg:inline-flex"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
              />
            </button>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
        </>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {showStartChat && chatNumber && (
          <button
            type="button"
            onClick={() => void startChat()}
            disabled={startingChat}
            className="flex w-full items-center gap-3 border-b border-border px-4 py-3 text-left transition-colors hover:bg-muted/60 disabled:opacity-70"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
              {startingChat ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <MessageCirclePlus className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-foreground">
                {t("startChatWith", { number: formatChatNumber(chatNumber) })}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {t("startChatHint")}
              </span>
            </span>
          </button>
        )}
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          showStartChat ? null : <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <SwipeActions
                key={conv.id}
                actions={swipeActionsFor(conv)}
                open={swipeOpenId === conv.id}
                onOpenChange={(open) => setSwipeOpenId(open ? conv.id : null)}
                onLongPress={() => toggleSelected(conv.id)}
                disabled={selectionMode}
              >
                <ConversationItem
                  conversation={conv}
                  isActive={conv.id === activeConversationId}
                  onSelect={selectionMode ? (c) => toggleSelected(c.id) : handleSelect}
                  selectionMode={selectionMode}
                  selected={selected.has(conv.id)}
                  pinned={filter !== "archived" && isPinned(prefs.get(conv.id))}
                  muted={isMuted(prefs.get(conv.id), now)}
                  t={t}
                />
              </SwipeActions>
            ))}
          </div>
        )}
      </ScrollArea>

      <Dialog open={deleteIds !== null} onOpenChange={(open) => !open && !busy && setDeleteIds(null)}>
        <DialogContent className="border-border bg-popover sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">
              {tA("deleteTitle", { count: deleteIds?.length ?? 0 })}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">{tA("deleteDesc")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteIds(null)} disabled={busy}>
              {tA("cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()} disabled={busy}>
              <Trash2 className="h-4 w-4" />
              {tA("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  selectionMode: boolean;
  selected: boolean;
  pinned: boolean;
  muted: boolean;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  selectionMode,
  selected,
  pinned,
  muted,
  t,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  // Exact time of the last message, in this device's own timezone:
  // the time for today, then "Yesterday", the weekday, the date.
  const locale = useLocale();
  const lastMessageDate = conversation.last_message_at
    ? new Date(conversation.last_message_at)
    : null;
  const timeAgo = lastMessageDate
    ? formatListTime(lastMessageDate, new Date(), {
        locale,
        yesterdayLabel: t("yesterday"),
      })
    : "";
  // Hover shows the full date and time.
  const timeTitle = lastMessageDate
    ? lastMessageDate.toLocaleString(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : undefined;

  return (
    <button
      onClick={handleClick}
      aria-pressed={selectionMode ? selected : undefined}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && !selectionMode && "border-l-2 border-primary bg-muted/70",
        selected && "bg-primary/10 hover:bg-primary/15",
      )}
    >
      {/* Avatar (a tick while selected) */}
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
        {selected && (
          <span className="absolute -bottom-0.5 -right-0.5 z-10 flex h-5 w-5 items-center justify-center rounded-full border-2 border-card bg-primary text-primary-foreground">
            <Check className="h-3 w-3" />
          </span>
        )}
        {contact?.avatar_url ? (
          // Profile photos come from any host; next/image only takes listed ones.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span
            className="shrink-0 text-[10px] text-muted-foreground"
            title={timeTitle}
          >
            {timeAgo}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {muted && <BellOff className="h-3 w-3 text-muted-foreground" aria-label={t("mutedLabel")} />}
            {pinned && <Pin className="h-3 w-3 rotate-45 text-muted-foreground" aria-label={t("pinnedLabel")} />}
            {isSnoozed(conversation) && (
              <span
                className="flex items-center gap-0.5 text-[10px] text-amber-500"
                title={new Date(conversation.snoozed_until!).toLocaleString(locale, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              >
                <AlarmClock className="h-3 w-3" />
              </span>
            )}
            {conversation.unread_count > 0 && (
              <span
                className={cn(
                  "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold",
                  muted ? "bg-muted-foreground/40 text-foreground" : "bg-primary text-primary-foreground",
                )}
              >
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
      </div>
    </button>
  );
}
