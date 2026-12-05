"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { AlertCircle, GalleryHorizontalEnd, Loader2, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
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
import { CarouselStrip, WhatsAppText } from "@/components/campaigns/carousel-preview";
import { useCan } from "@/hooks/use-can";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { MessageTemplate } from "@/types";

/** Meta's template statuses, as shown here. */
const STATUS_STYLE: Record<string, string> = {
  APPROVED: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400",
  PENDING: "bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400",
  IN_APPEAL: "bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400",
  REJECTED: "bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400",
  PAUSED: "bg-orange-500/10 text-orange-600 border-orange-500/20 dark:text-orange-400",
  DISABLED: "bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400",
  PENDING_DELETION: "bg-slate-500/10 text-muted-foreground border-slate-500/20",
  DRAFT: "bg-slate-500/10 text-muted-foreground border-slate-500/20",
};

export default function CarouselTemplatesPage() {
  const t = useTranslations("Campaigns.templates");
  const router = useRouter();
  const canEdit = useCan("edit-settings");
  const canSend = useCan("send-messages");
  const [items, setItems] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [toDelete, setToDelete] = useState<MessageTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    const { data, error: err } = await createClient()
      .from("message_templates")
      .select("*")
      .not("carousel_cards", "is", null)
      .order("created_at", { ascending: false });
    if (err) setError(err.message);
    else {
      setError(null);
      setItems((data ?? []) as MessageTemplate[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function sync() {
    setSyncing(true);
    try {
      const res = await fetch("/api/whatsapp/templates/sync", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t("syncFailed"));
      toast.success(t("synced"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("syncFailed"));
    } finally {
      setSyncing(false);
    }
  }

  async function remove() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/whatsapp/templates/${toDelete.id}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t("deleteFailed"));
      setItems((prev) => prev.filter((x) => x.id !== toDelete.id));
      toast.success(t("deleted"));
      setToDelete(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("deleteFailed"));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-xl text-sm text-muted-foreground">{t("intro")}</p>
        <div className="flex gap-2">
          {canEdit && (
            <Button variant="outline" size="sm" onClick={() => void sync()} disabled={syncing}>
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {t("sync")}
            </Button>
          )}
          {canEdit && (
            <Button size="sm" onClick={() => router.push("/campaigns/templates/new")}>
              <Plus className="h-4 w-4" />
              {t("new")}
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="h-72 animate-pulse rounded-xl border border-border bg-card" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm">
          <p className="font-medium text-foreground">{t("errorTitle")}</p>
          <p className="mt-1 text-muted-foreground">{t("errorHint")}</p>
          <p className="mt-2 font-mono text-xs text-red-500">{error}</p>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <GalleryHorizontalEnd className="h-6 w-6" />
          </span>
          <p className="mt-4 text-base font-semibold text-foreground">{t("emptyTitle")}</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{t("emptyBody")}</p>
          {canEdit ? (
            <Button className="mt-5" onClick={() => router.push("/campaigns/templates/new")}>
              <Plus className="h-4 w-4" />
              {t("new")}
            </Button>
          ) : (
            <p className="mt-4 text-xs text-muted-foreground">{t("adminOnly")}</p>
          )}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {items.map((tpl) => {
            const status = tpl.status ?? "DRAFT";
            const problem = tpl.rejection_reason || tpl.submission_error;
            return (
              <div key={tpl.id} className="flex flex-col rounded-xl border border-border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-sm font-medium text-foreground">{tpl.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {tpl.language} · {t("cardCount", { count: tpl.carousel_cards?.length ?? 0 })} ·{" "}
                      {format(new Date(tpl.created_at), "d MMM yyyy")}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                      STATUS_STYLE[status] ?? STATUS_STYLE.DRAFT,
                    )}
                  >
                    {t(`status.${STATUS_STYLE[status] ? status : "DRAFT"}`)}
                  </span>
                </div>

                <div className="mt-3 rounded-lg bg-[#efeae2] p-2.5 dark:bg-[#0b141a]">
                  <div className="mb-2 max-w-[90%] rounded-lg bg-white px-2.5 py-1.5 text-[13px] leading-snug text-[#111b21] dark:bg-[#202c33] dark:text-[#e9edef]">
                    <p className="line-clamp-3 whitespace-pre-wrap break-words">
                      <WhatsAppText text={tpl.body_text} />
                    </p>
                  </div>
                  <CarouselStrip cards={tpl.carousel_cards ?? []} cardWidth={170} />
                </div>

                {problem && (
                  <p className="mt-3 flex items-start gap-1.5 rounded-md border border-red-500/20 bg-red-500/5 px-2 py-1.5 text-xs text-red-600 dark:text-red-400">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{problem}</span>
                  </p>
                )}
                {status === "PENDING" && (
                  <p className="mt-3 text-xs text-muted-foreground">{t("pendingHint")}</p>
                )}

                <div className="mt-4 flex items-center justify-end gap-2 border-t border-border pt-3">
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground hover:text-red-500"
                      onClick={() => setToDelete(tpl)}
                    >
                      <Trash2 className="h-4 w-4" />
                      {t("delete")}
                    </Button>
                  )}
                  {status === "APPROVED" && canSend && (
                    <Button size="sm" onClick={() => router.push(`/campaigns/new?template=${tpl.id}`)}>
                      <Send className="h-4 w-4" />
                      {t("useInCampaign")}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={!!toDelete} onOpenChange={(o) => !o && !deleting && setToDelete(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t(toDelete?.meta_template_id ? "deleteBodyMeta" : "deleteBodyLocal", { name: toDelete?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setToDelete(null)} disabled={deleting}>
              {t("cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={deleting}>
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
