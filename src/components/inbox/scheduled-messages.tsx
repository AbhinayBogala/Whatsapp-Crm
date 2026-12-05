"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { CalendarClock, Clock, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";
import {
  SEND_LATER_MAX_MS,
  SEND_LATER_PRESETS,
  sendLaterPresetAt,
  validateSendLaterAt,
} from "@/lib/conversations/send-later";
import { dispatchDueScheduled } from "@/lib/conversations/scheduled-client";
import { cn } from "@/lib/utils";
import type { ScheduledMessage } from "@/types";

const BODY_MAX = 4096;

/**
 * "Send later" (migration 066): the list of messages waiting to go out
 * in this chat, shown above the composer, and the dialog to schedule
 * one. The cron job sends them when their time comes.
 */
export function ScheduledMessages({
  conversationId,
  accountId,
  userId,
  resyncToken,
  draft,
  onDraftHandled,
}: {
  conversationId: string;
  accountId: string | null;
  userId: string | null;
  resyncToken: number;
  /** Non-null opens the dialog with this text. */
  draft: { text: string; clear: () => void } | null;
  onDraftHandled: () => void;
}) {
  const t = useTranslations("ScheduledMessages");
  const [items, setItems] = useState<ScheduledMessage[]>([]);
  const [body, setBody] = useState("");
  const [when, setWhen] = useState("");
  const [saving, setSaving] = useState(false);
  const open = draft !== null;

  const load = useCallback(async () => {
    const { data, error } = await createClient()
      .from("scheduled_messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .in("status", ["pending", "sending"])
      .order("send_at", { ascending: true });
    if (!error) setItems((data ?? []) as ScheduledMessage[]);
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load, resyncToken]);

  // While something is waiting, send it the moment it's due and
  // refresh so a sent message drops off the list.
  useEffect(() => {
    const next = items.find((m) => m.status === "pending");
    if (!next) {
      if (items.length === 0) return;
      const id = window.setTimeout(() => void load(), 15_000);
      return () => window.clearTimeout(id);
    }
    // Just after it's due; if it's already overdue, retry every 15s.
    const left = new Date(next.send_at).getTime() - Date.now();
    const wait = left > 0 ? Math.min(left + 1_000, 60_000) : 15_000;
    const id = window.setTimeout(async () => {
      await dispatchDueScheduled();
      void load();
    }, wait);
    return () => window.clearTimeout(id);
  }, [items, load]);

  // The clock shown in the dialog, so the agent can check the time.
  const [nowTick, setNowTick] = useState(() => new Date());
  useEffect(() => {
    if (!open) return;
    setNowTick(new Date());
    const id = window.setInterval(() => setNowTick(new Date()), 15_000);
    return () => window.clearInterval(id);
  }, [open]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    if (!draft) return;
    setBody(draft.text);
    setWhen(format(sendLaterPresetAt("1h"), "yyyy-MM-dd'T'HH:mm"));
  }, [draft]);

  async function save() {
    const text = body.trim();
    if (!text) {
      toast.error(t("emptyBody"));
      return;
    }
    const sendAt = new Date(when);
    const problem = validateSendLaterAt(sendAt);
    if (problem) {
      toast.error(t(`problem.${problem}`));
      return;
    }
    if (!accountId || !userId) return;
    setSaving(true);
    try {
      const { data, error } = await createClient()
        .from("scheduled_messages")
        .insert({
          account_id: accountId,
          conversation_id: conversationId,
          created_by: userId,
          body: text,
          send_at: sendAt.toISOString(),
        })
        .select("*")
        .single();
      if (error) {
        toast.error(t("saveFailed", { error: error.message }));
        return;
      }
      setItems((prev) =>
        [...prev, data as ScheduledMessage].sort((a, b) => a.send_at.localeCompare(b.send_at)),
      );
      // The text came from the composer: it's scheduled now, so clear it.
      if (draft && text === draft.text.trim()) draft.clear();
      toast.success(t("saved", { time: format(sendAt, "PPp") }));
      onDraftHandled();
    } finally {
      setSaving(false);
    }
  }

  async function cancel(id: string) {
    const { data, error } = await createClient()
      .from("scheduled_messages")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "pending")
      .select("id");
    if (error || !data || data.length === 0) {
      toast.error(t("cancelFailed"));
      void load();
      return;
    }
    setItems((prev) => prev.filter((m) => m.id !== id));
    toast.success(t("cancelled"));
  }

  return (
    <>
      {items.length > 0 && (
        <div className="max-h-28 space-y-1 overflow-y-auto border-t border-border bg-sky-500/5 px-3 py-2">
          {items.map((m) => (
            <div key={m.id} className="flex items-center gap-2 text-xs">
              <Clock className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
              <span className="shrink-0 font-medium text-sky-700 dark:text-sky-300">
                {format(new Date(m.send_at), "EEE d MMM, p")}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{m.body}</span>
              {m.status === "pending" ? (
                <button
                  type="button"
                  onClick={() => void cancel(m.id)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={t("cancel")}
                >
                  <X className="h-3 w-3" />
                  <span className="hidden sm:inline">{t("cancel")}</span>
                </button>
              ) : (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
              )}
            </div>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={(o) => !o && !saving && onDraftHandled()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" />
              {t("title")}
            </DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={BODY_MAX}
            rows={4}
            placeholder={t("bodyPlaceholder")}
            className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
          />

          <div className="flex flex-wrap gap-1.5">
            {SEND_LATER_PRESETS.map((p) => {
              const at = sendLaterPresetAt(p);
              const value = format(at, "yyyy-MM-dd'T'HH:mm");
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setWhen(value)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs",
                    when === value
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`preset.${p}`)} · {format(at, "EEE p")}
                </button>
              );
            })}
          </div>
          <Input
            type="datetime-local"
            value={when}
            min={format(new Date(), "yyyy-MM-dd'T'HH:mm")}
            max={format(new Date(Date.now() + SEND_LATER_MAX_MS), "yyyy-MM-dd'T'HH:mm")}
            onChange={(e) => setWhen(e.target.value)}
            aria-label={t("when")}
          />
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock className="h-3.5 w-3.5" />
            {t("timeNow", { time: format(nowTick, "EEE d MMM, p"), zone: timeZone })}
          </p>
          {when && !Number.isNaN(new Date(when).getTime()) && (
            <p className="text-xs font-medium text-foreground">
              {t("willSend", { time: format(new Date(when), "EEE d MMM, p") })}
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">{t("windowNote")}</p>

          <DialogFooter>
            <Button variant="outline" onClick={onDraftHandled} disabled={saving}>
              {t("close")}
            </Button>
            <Button onClick={() => void save()} disabled={saving || !body.trim() || !when}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />}
              {t("schedule")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
