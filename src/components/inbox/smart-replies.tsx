"use client";

import { useState } from "react";
import { Loader2, Pencil, RefreshCw, Send, Sparkles, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface SmartRepliesProps {
  conversationId: string;
  disabled?: boolean;
  /** Send this reply straight away. */
  onSend: (text: string) => void;
  /** Put this reply in the composer to edit before sending. */
  onEdit: (text: string) => void;
}

/**
 * The "Smart replies" strip above the composer. On request it asks the
 * AI for three short replies based on the conversation; tapping one
 * sends it, the pencil drops it in the box to edit first. Suggestions
 * are only fetched when the agent asks, so no AI spend happens on
 * simply opening a chat.
 */
export function SmartReplies({ conversationId, disabled, onSend, onEdit }: SmartRepliesProps) {
  const t = useTranslations("Inbox.smartReplies");
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<string[] | null>(null);

  const load = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch("/api/ai/suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "ai_not_configured") toast.error(t("notConfigured"));
        else if (data.code === "no_messages") toast.error(t("noMessages"));
        else if (res.status === 429 || data.code === "rate_limited") toast.error(t("rateLimited"));
        else toast.error(data.error ?? t("failed"));
        return;
      }
      const list = Array.isArray(data.suggestions)
        ? data.suggestions.filter((s: unknown): s is string => typeof s === "string" && !!s.trim())
        : [];
      if (list.length === 0) {
        toast.error(t("failed"));
        return;
      }
      setSuggestions(list);
    } catch {
      toast.error(t("failed"));
    } finally {
      setLoading(false);
    }
  };

  if (!suggestions) {
    return (
      <div className="mb-2 flex">
        <button
          type="button"
          disabled={disabled || loading}
          onClick={load}
          className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/5 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {loading ? t("loading") : t("button")}
        </button>
      </div>
    );
  }

  return (
    <div className="mb-2 space-y-1.5">
      <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
        <Sparkles className="h-3 w-3 text-primary" />
        <span>{t("title")}</span>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          title={t("refresh")}
          aria-label={t("refresh")}
          className="ml-auto rounded p-1 hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </button>
        <button
          type="button"
          onClick={() => setSuggestions(null)}
          title={t("close")}
          aria-label={t("close")}
          className="rounded p-1 hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto sm:flex-row sm:max-h-none sm:overflow-x-auto">
        {suggestions.map((s, i) => (
          <div
            key={`${i}-${s}`}
            className={cn(
              "group flex min-w-0 items-start gap-1 rounded-xl border border-border bg-muted/40 text-xs sm:w-0 sm:flex-1",
              (disabled || loading) && "opacity-60",
            )}
          >
            <button
              type="button"
              disabled={disabled || loading}
              onClick={() => {
                onSend(s);
                setSuggestions(null);
              }}
              title={t("tapToSend")}
              className="flex min-w-0 flex-1 items-start gap-1.5 rounded-l-xl px-2.5 py-1.5 text-left hover:bg-primary/10"
            >
              <Send className="mt-0.5 h-3 w-3 shrink-0 text-primary" />
              <span className="line-clamp-3 whitespace-pre-line break-words">{s}</span>
            </button>
            <button
              type="button"
              disabled={disabled || loading}
              onClick={() => {
                onEdit(s);
                setSuggestions(null);
              }}
              title={t("edit")}
              aria-label={t("edit")}
              className="shrink-0 rounded-r-xl px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
