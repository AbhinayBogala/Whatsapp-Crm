"use client";

import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  CheckCheck,
  CheckSquare,
  CircleDot,
  MoreVertical,
  Pin,
  PinOff,
  Tag as TagIcon,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MUTE_OPTIONS, type MuteOption } from "@/lib/conversations/prefs";
import { SnoozeMenu } from "./snooze-menu";
import type { ConversationStatus, Tag } from "@/types";

const ICON_BUTTON =
  "inline-flex h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-muted disabled:opacity-50";

/**
 * Replaces the search bar while chats are selected (long-press a chat).
 * Quick actions as icons, the rest in the ⋮ menu.
 */
export function SelectionBar({
  count,
  allSelected,
  allPinned,
  allMuted,
  allArchived,
  busy,
  isOwner,
  teammates,
  tags,
  onCancel,
  onSelectAll,
  onPin,
  onMute,
  onArchive,
  onMarkRead,
  onAssign,
  onStatus,
  onTag,
  onSnooze,
  onDelete,
}: {
  count: number;
  allSelected: boolean;
  allPinned: boolean;
  allMuted: boolean;
  allArchived: boolean;
  busy: boolean;
  isOwner: boolean;
  teammates: { user_id: string; full_name: string | null }[];
  tags: Tag[];
  onCancel: () => void;
  onSelectAll: () => void;
  onPin: (pinned: boolean) => void;
  onMute: (option: MuteOption | null) => void;
  onArchive: (archived: boolean) => void;
  onMarkRead: () => void;
  onAssign: (agentId: string | null) => void;
  onStatus: (status: ConversationStatus) => void;
  onTag: (tagId: string) => void;
  onSnooze: (until: Date | null) => Promise<void>;
  onDelete: () => void;
}) {
  const t = useTranslations("ChatActions");

  return (
    <div className="flex items-center gap-1">
      <button type="button" onClick={onCancel} className={ICON_BUTTON} aria-label={t("cancelSelection")}>
        <X className="h-4 w-4" />
      </button>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
        {t("selectedCount", { count })}
      </span>

      <button
        type="button"
        disabled={busy}
        onClick={() => onPin(!allPinned)}
        className={ICON_BUTTON}
        aria-label={allPinned ? t("unpin") : t("pin")}
        title={allPinned ? t("unpin") : t("pin")}
      >
        {allPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
      </button>

      {allMuted ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onMute(null)}
          className={ICON_BUTTON}
          aria-label={t("unmute")}
          title={t("unmute")}
        >
          <Bell className="h-4 w-4" />
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger disabled={busy} className={ICON_BUTTON} aria-label={t("mute")} title={t("mute")}>
            <BellOff className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="border-border bg-popover">
            {/* base-ui's group label throws outside a group. */}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs text-muted-foreground">{t("muteFor")}</DropdownMenuLabel>
              {MUTE_OPTIONS.map((o) => (
                <DropdownMenuItem key={o} onClick={() => onMute(o)} className="text-sm">
                  {t(`muteOption.${o}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => onArchive(!allArchived)}
        className={ICON_BUTTON}
        aria-label={allArchived ? t("unarchive") : t("archive")}
        title={allArchived ? t("unarchive") : t("archive")}
      >
        {allArchived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
      </button>

      <SnoozeMenu snoozedUntil={null} disabled={busy} onSnooze={onSnooze} className="h-8 w-8 px-0 text-foreground" />

      <DropdownMenu>
        <DropdownMenuTrigger disabled={busy} className={ICON_BUTTON} aria-label={t("more")} title={t("more")}>
          <MoreVertical className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52 border-border bg-popover">
          <DropdownMenuItem onClick={onSelectAll} className="text-sm">
            <CheckSquare className="mr-2 h-4 w-4" />
            {allSelected ? t("selectNone") : t("selectAll")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onMarkRead} className="text-sm">
            <CheckCheck className="mr-2 h-4 w-4" />
            {t("markRead")}
          </DropdownMenuItem>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="text-sm">
              <UserPlus className="mr-2 h-4 w-4" />
              {t("assignTo")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 overflow-y-auto border-border bg-popover">
              <DropdownMenuItem onClick={() => onAssign(null)} className="text-sm text-muted-foreground">
                {t("unassign")}
              </DropdownMenuItem>
              {teammates.map((m) => (
                <DropdownMenuItem key={m.user_id} onClick={() => onAssign(m.user_id)} className="text-sm">
                  {m.full_name || t("teammate")}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="text-sm">
              <CircleDot className="mr-2 h-4 w-4" />
              {t("status")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="border-border bg-popover">
              {(["open", "pending", "closed"] as const).map((s) => (
                <DropdownMenuItem key={s} onClick={() => onStatus(s)} className="text-sm">
                  {t(`statusOption.${s}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          {tags.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="text-sm">
                <TagIcon className="mr-2 h-4 w-4" />
                {t("addTag")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 overflow-y-auto border-border bg-popover">
                {tags.map((tag) => (
                  <DropdownMenuItem key={tag.id} onClick={() => onTag(tag.id)} className="text-sm">
                    <span className="mr-2 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                    <span className="truncate">{tag.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}

          {isOwner && (
            <>
              <DropdownMenuSeparator className="bg-border" />
              <DropdownMenuItem onClick={onDelete} className="text-sm text-red-500 focus:text-red-500">
                <Trash2 className="mr-2 h-4 w-4" />
                {t("delete")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
