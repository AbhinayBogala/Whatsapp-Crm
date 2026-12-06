"use client";

import { useEffect, useMemo, useState } from "react";
import { BellRing, Loader2, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { PlatformAccount } from "@/lib/platform/admin";
import {
  ANNOUNCEMENT_MAX_BODY,
  ANNOUNCEMENT_MAX_TITLE,
  ANNOUNCEMENT_PAGES,
  type AnnouncementPage,
} from "@/lib/push/announcement";

interface Reach {
  ready: boolean;
  devices: number;
  users: number;
  byAccount: Record<string, { devices: number; users: number }>;
}

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";

/**
 * Master control: send a push notification to everyone who turned on
 * DevilX notifications, or to one account's team.
 */
export function PlatformPushCard({ accounts }: { accounts: PlatformAccount[] }) {
  const t = useTranslations("PlatformAdmin.push");
  const [reach, setReach] = useState<Reach | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [page, setPage] = useState<AnnouncementPage>("/dashboard");
  const [accountId, setAccountId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);

  async function loadReach() {
    const res = await fetch("/api/admin/push").catch(() => null);
    if (res?.ok) setReach((await res.json()) as Reach);
  }

  useEffect(() => {
    void loadReach();
  }, []);

  const target = useMemo(() => {
    if (!reach) return null;
    if (!accountId) return { devices: reach.devices, users: reach.users };
    return reach.byAccount[accountId] ?? { devices: 0, users: 0 };
  }, [reach, accountId]);

  const accountName = accounts.find((a) => a.id === accountId)?.name;
  const canSend =
    !!title.trim() && !!body.trim() && !!target && target.devices > 0 && reach?.ready !== false;

  async function send() {
    setSending(true);
    try {
      const res = await fetch("/api/admin/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), body: body.trim(), url: page, accountId: accountId || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        sent?: number;
        removed?: number;
        failed?: number;
      };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(t("sent", { sent: data.sent ?? 0 }));
      if ((data.removed ?? 0) + (data.failed ?? 0) > 0) {
        toast.info(t("someMissed", { removed: data.removed ?? 0, failed: data.failed ?? 0 }));
      }
      setConfirming(false);
      setTitle("");
      setBody("");
      void loadReach();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <BellRing className="h-4 w-4 text-primary" />
            {t("title")}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("description")}</p>
        </div>
        {target && (
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
            {t("reach", { devices: target.devices, users: target.users })}
          </span>
        )}
      </div>

      {reach && !reach.ready && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t("notConfigured")}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium">{t("titleLabel")}</span>
            <Input
              value={title}
              maxLength={ANNOUNCEMENT_MAX_TITLE}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("titlePlaceholder")}
            />
          </label>
          <label className="block space-y-1">
            <span className="flex justify-between text-xs font-medium">
              {t("messageLabel")}
              <span className="font-normal text-muted-foreground">
                {body.length}/{ANNOUNCEMENT_MAX_BODY}
              </span>
            </span>
            <Textarea
              value={body}
              maxLength={ANNOUNCEMENT_MAX_BODY}
              rows={3}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("messagePlaceholder")}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium">{t("audience")}</span>
              <select className={SELECT_CLASS} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">{t("everyone")}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium">{t("opens")}</span>
              <select
                className={SELECT_CLASS}
                value={page}
                onChange={(e) => setPage(e.target.value as AnnouncementPage)}
              >
                {ANNOUNCEMENT_PAGES.map((p) => (
                  <option key={p} value={p}>
                    {t(`page.${p.slice(1)}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* What it looks like on a phone's lock screen. */}
        <div className="flex flex-col justify-between gap-3 rounded-xl bg-muted/60 p-3">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t("preview")}</p>
          <div className="flex gap-3 rounded-2xl bg-background/90 p-3 shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/icon-192.png" alt="" className="h-9 w-9 shrink-0 rounded-lg" />
            <div className="min-w-0">
              <p className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-semibold">
                  {title.trim() || t("titlePlaceholder")}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{t("now")}</span>
              </p>
              <p className="line-clamp-3 break-words text-sm text-muted-foreground">
                {body.trim() || t("messagePlaceholder")}
              </p>
            </div>
          </div>
          <Button onClick={() => setConfirming(true)} disabled={!canSend} className="self-end">
            <Send className="h-4 w-4" />
            {t("send")}
          </Button>
        </div>
      </div>

      <Dialog open={confirming} onOpenChange={(o) => !sending && setConfirming(o)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("confirmTitle")}</DialogTitle>
            <DialogDescription>
              {accountName
                ? t("confirmAccount", { name: accountName, devices: target?.devices ?? 0 })
                : t("confirmEveryone", { devices: target?.devices ?? 0, users: target?.users ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg bg-muted p-3 text-sm">
            <p className="font-semibold">{title.trim()}</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-muted-foreground">{body.trim()}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={sending}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void send()} disabled={sending}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {t("sendNow")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
