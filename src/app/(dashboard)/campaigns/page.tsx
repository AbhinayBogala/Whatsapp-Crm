"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { GalleryHorizontalEnd, Megaphone, Plus, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { GatedButton } from "@/components/ui/gated-button";
import { useCan } from "@/hooks/use-can";
import { createClient } from "@/lib/supabase/client";
import { getBroadcastStatus } from "@/lib/broadcast-status";
import { campaignStats, formatRate } from "@/lib/campaigns/stats";
import { cn } from "@/lib/utils";
import type { Broadcast } from "@/types";

const POLL_MS = 5_000;

export default function CampaignsPage() {
  const t = useTranslations("Campaigns.list");
  const tStatus = useTranslations("Broadcasts.status");
  const tGate = useTranslations("GatedButton");
  const router = useRouter();
  const canCreate = useCan("send-messages");
  const [items, setItems] = useState<Broadcast[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await createClient()
      .from("broadcasts")
      .select("*")
      .eq("campaign_type", "carousel")
      .order("created_at", { ascending: false })
      .limit(200);
    if (err) setError(err.message);
    else {
      setError(null);
      setItems((data ?? []) as Broadcast[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(id);
  }, [load]);

  // Keep counts fresh while a campaign is going out.
  const live = useMemo(() => items.some((b) => b.status === "sending"), [items]);
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [live, load]);

  if (loading) return <ListSkeleton />;

  if (error) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-sm">
        <p className="font-medium text-foreground">{t("errorTitle")}</p>
        <p className="mt-1 text-muted-foreground">{t("errorHint")}</p>
        <p className="mt-2 font-mono text-xs text-red-500">{error}</p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => void load()}>
          <RefreshCw className="h-4 w-4" />
          {t("retry")}
        </Button>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Megaphone className="h-6 w-6" />
        </span>
        <p className="mt-4 text-base font-semibold text-foreground">{t("emptyTitle")}</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">{t("emptyBody")}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="outline" onClick={() => router.push("/campaigns/templates/new")}>
            <GalleryHorizontalEnd className="h-4 w-4" />
            {t("designTemplate")}
          </Button>
          <GatedButton
            canAct={canCreate}
            gateReason={tGate("reasons.createBroadcasts")}
            onClick={() => router.push("/campaigns/new")}
          >
            <Plus className="h-4 w-4" />
            {t("create")}
          </GatedButton>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("count", { count: items.length })}</p>
        <GatedButton
          canAct={canCreate}
          gateReason={tGate("reasons.createBroadcasts")}
          onClick={() => router.push("/campaigns/new")}
          size="sm"
        >
          <Plus className="h-4 w-4" />
          {t("create")}
        </GatedButton>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="hidden grid-cols-[minmax(0,2fr)_110px_repeat(4,minmax(0,1fr))] gap-3 border-b border-border px-4 py-2.5 text-xs font-medium text-muted-foreground md:grid">
          <span>{t("colCampaign")}</span>
          <span>{t("colStatus")}</span>
          <span className="text-right">{t("colRecipients")}</span>
          <span className="text-right">{t("colDelivered")}</span>
          <span className="text-right">{t("colRead")}</span>
          <span className="text-right">{t("colFailed")}</span>
        </div>
        <ul className="divide-y divide-border">
          {items.map((b) => {
            const s = campaignStats(b);
            const status = getBroadcastStatus(b.status);
            return (
              <li key={b.id}>
                <Link
                  href={`/broadcasts/${b.id}`}
                  className="grid gap-2 px-4 py-3 transition-colors hover:bg-muted/40 md:grid-cols-[minmax(0,2fr)_110px_repeat(4,minmax(0,1fr))] md:items-center md:gap-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{b.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {b.template_name} ·{" "}
                      {b.status === "scheduled" && b.scheduled_at
                        ? t("scheduledFor", { when: format(new Date(b.scheduled_at), "d MMM yyyy, p") })
                        : format(new Date(b.created_at), "d MMM yyyy, p")}
                    </p>
                  </div>
                  <span>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        status.classes,
                        status.pulse && "animate-pulse",
                      )}
                    >
                      {tStatus(status.label)}
                    </span>
                  </span>
                  <Metric label={t("colRecipients")} value={s.recipients.toLocaleString()} />
                  <Metric
                    label={t("colDelivered")}
                    value={s.delivered.toLocaleString()}
                    sub={formatRate(s.deliveryRate)}
                  />
                  <Metric label={t("colRead")} value={s.read.toLocaleString()} sub={formatRate(s.readRate)} />
                  <Metric
                    label={t("colFailed")}
                    value={s.failed.toLocaleString()}
                    sub={formatRate(s.failureRate)}
                    danger={s.failed > 0}
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  sub,
  danger,
}: {
  label: string;
  value: string;
  sub?: string;
  danger?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
      <span className="text-xs text-muted-foreground md:hidden">{label}</span>
      <span className="text-sm tabular-nums">
        <span className={cn("font-medium text-foreground", danger && "text-red-500")}>{value}</span>
        {sub && <span className="ml-1.5 text-xs text-muted-foreground">{sub}</span>}
      </span>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="h-16 animate-pulse rounded-xl border border-border bg-card" />
      ))}
    </div>
  );
}
