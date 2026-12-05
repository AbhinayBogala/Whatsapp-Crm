"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AtSign, Loader2, Lock, Send } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  activeMentionQuery,
  filterMentionables,
  type MentionableMember,
} from "@/lib/notes/mentions";

interface NoteComposerProps {
  members: MentionableMember[];
  /** Saves the note; resolves true on success so the box clears. */
  onSave: (body: string) => Promise<boolean>;
  readOnly: boolean;
  /** Enter saves on keyboard devices (same rule as the reply box). */
  enterSends: boolean;
}

/**
 * Private team note box. Only teammates see notes; "@" opens a list of
 * teammates to mention, and the people mentioned get notified.
 */
export function NoteComposer({ members, onSave, readOnly, enterSends }: NoteComposerProps) {
  const t = useTranslations("Notes");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [highlight, setHighlight] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);

  const suggestions = mention ? filterMentionables(members, mention.query) : [];
  const showSuggestions = suggestions.length > 0;

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  const updateMention = (value: string, caret: number) => {
    const next = activeMentionQuery(value, caret);
    setMention(next);
    setHighlight(0);
  };

  const pick = useCallback(
    (member: MentionableMember) => {
      if (!mention || !member.full_name) return;
      const el = ref.current;
      const caret = el?.selectionStart ?? text.length;
      const insert = `@${member.full_name.trim()} `;
      const next = text.slice(0, mention.start) + insert + text.slice(caret);
      setText(next);
      setMention(null);
      requestAnimationFrame(() => {
        const pos = mention.start + insert.length;
        el?.focus();
        el?.setSelectionRange(pos, pos);
        resize();
      });
    },
    [mention, text],
  );

  const save = useCallback(async () => {
    const body = text.trim();
    if (!body || saving || readOnly) return;
    setSaving(true);
    try {
      if (await onSave(body)) {
        setText("");
        setMention(null);
        requestAnimationFrame(resize);
      }
    } finally {
      setSaving(false);
    }
  }, [text, saving, readOnly, onSave]);

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (showSuggestions) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlight((h) => (h + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(suggestions[highlight] ?? suggestions[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && enterSends) {
      e.preventDefault();
      void save();
    }
  }

  return (
    <div className="relative">
      {showSuggestions && (
        <ul
          role="listbox"
          className="absolute bottom-full left-0 z-20 mb-2 w-64 overflow-hidden rounded-lg border border-border bg-popover py-1 shadow-lg"
        >
          {suggestions.map((m, i) => (
            <li key={m.user_id} role="option" aria-selected={i === highlight}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(m);
                }}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm",
                  i === highlight ? "bg-muted text-foreground" : "text-popover-foreground",
                )}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">
                  {m.full_name?.trim().charAt(0).toUpperCase()}
                </span>
                <span className="truncate">{m.full_name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-end gap-2">
        <textarea
          ref={ref}
          value={text}
          rows={1}
          disabled={readOnly}
          onChange={(e) => {
            setText(e.target.value);
            updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
            resize();
          }}
          onKeyDown={onKeyDown}
          onClick={(e) => updateMention(text, e.currentTarget.selectionStart ?? text.length)}
          onBlur={() => setTimeout(() => setMention(null), 150)}
          className="scrollbar-none min-w-0 flex-1 resize-none rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-amber-500/70 disabled:cursor-not-allowed disabled:opacity-50"
        />
        <Button
          size="sm"
          onClick={() => void save()}
          disabled={!text.trim() || saving || readOnly}
          title={t("save")}
          aria-label={t("save")}
          className="h-9 w-9 shrink-0 bg-amber-500 p-0 text-white hover:bg-amber-500/90 disabled:opacity-40"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </div>
      <p className="mt-1 flex items-center gap-1 pl-1 text-[10px] text-muted-foreground">
        <Lock className="h-3 w-3" />
        {t("hint")}
      </p>
    </div>
  );
}

/** A private note in the chat timeline, styled apart from messages. */
export function NoteBubble({
  body,
  authorName,
  time,
  canDelete,
  onDelete,
  memberNames,
  mentionsMe = false,
}: {
  body: string;
  authorName: string;
  time: string;
  canDelete: boolean;
  onDelete: () => void;
  /** Teammates' full names, to highlight "@Name" mentions. */
  memberNames: string[];
  /** This note @mentions the viewer: flag it so they spot it. */
  mentionsMe?: boolean;
}) {
  const t = useTranslations("Notes");
  const parts = splitMentions(body, memberNames);
  return (
    <div className="flex justify-center">
      <div
        className={cn(
          "group w-full max-w-[85%] rounded-xl border border-dashed border-amber-500/50 bg-amber-50 px-3 py-2 shadow-sm dark:bg-amber-500/10 sm:max-w-[70%]",
          mentionsMe && "border-solid ring-2 ring-amber-500/40",
        )}
      >
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <Lock className="h-3 w-3" />
          <span>{t("label", { name: authorName })}</span>
          <span className="ml-auto font-normal opacity-70">{time}</span>
          {canDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="ml-1 hidden rounded px-1 text-[10px] font-normal hover:bg-amber-500/20 group-hover:inline"
            >
              {t("delete")}
            </button>
          )}
        </div>
        {mentionsMe && (
          <p className="mb-1 inline-flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-semibold text-white">
            <AtSign className="h-3 w-3" />
            {t("mentionedYou")}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words text-sm text-foreground">
          {parts.map((part, i) =>
            part.startsWith("@") ? (
              <span key={i} className="font-semibold text-amber-700 dark:text-amber-300">
                {part}
              </span>
            ) : (
              <span key={i}>{part}</span>
            ),
          )}
        </p>
        <p className="mt-1 flex items-center gap-1 text-[10px] text-amber-700/80 dark:text-amber-300/80">
          <Lock className="h-2.5 w-2.5" />
          {t("privateTag")}
        </p>
      </div>
    </div>
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split a note into plain text and "@Full Name" mention pieces. */
function splitMentions(body: string, names: string[]): string[] {
  const usable = names
    .map((n) => n.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (usable.length === 0) return [body];
  const re = new RegExp(`(@(?:${usable.map(escapeRegExp).join("|")}))(?![\\p{L}\\p{N}_])`, "giu");
  return body.split(re);
}
