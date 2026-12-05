"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ArrowLeft, BarChart3, CheckCheck, Eye, Info, Send, Users, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";

import { BarChart } from "@/components/tremor/bar-chart";
import { createClient } from "@/lib/supabase/client";
import { campaignStats, formatRate, sumCampaignStats } from "@/lib/campaigns/stats";
import { cn } from "@/lib/utils";
import type { Broadcast } from "@/types";

interface FailureRow {
  error_message: string | null;
}

const RANGES = [7, 30, 90, 0] as const;

export default function BroadcastReportsPage() {
  const t = useTranslations("Broadcasts.reports");
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [items, setItems] = useState<Broadcast[] | null>(null);
  const [failures, setFailures] = useState<{ reason: string; count: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setItems(null);
      setFailures(null);
      const db = createClient();
      let q = db
        .from("broadcasts")
        .select("*")
        .neq("status", "draft")
        .order("created_at", { ascending: false })
        .limit(500);
      if (range > 0) q = q.gte("created_at", new Date(Date.now() - range * 86_400_000).toISOString());
      const { data, error: err } = await q;
      if (cancelled) return;
      if (err) {
        setError(err.message);
        setItems([]);
        return;
      }
      const list = (data ?? []) as Broadcast[];
      setError(null);
      setItems(list);

      // Failure reasons, from the recipients Meta (or the send step) refused.
      const ids = list.filter((b) => (b.failed_count ?? 0) > 0).map((b) => b.id);
      if (ids.length === 0) {
        setFailures([]);
        return;
      }
      const { data: rows } = await db
        .from("broadcast_recipients")
        .select("error_message")
        .in("broadcast_id", ids.slice(0, 100))
        .eq("status", "failed")
        .limit(5000);
      if (cancelled) return;
      const counts = new Map<string, number>();
      for (const r of (rows ?? []) as FailureRow[]) {
        const reason = (r.error_message ?? "").trim() || t("unknownReason");
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
      }
      setFailures(
        [...counts.entries()]
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 8),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [range, t]);

  const totals = useMemo(() => (items ? sumCampaignStats(items) : null), [items]);
  const chartData = useMemo(
    () =>
      (items ?? [])
        .filter((b) => (b.sent_count ?? 0) > 0)
        .slice(0, 12)
        .reverse()
        .map((b) => {
          const s = campaignStats(b);
          return {
            campaign: b.name.length > 18 ? `${b.name.slice(0, 17)}…` : b.name,
            [t("deliveryRate")]: s.deliveryRate ?? 0,
            [t("readRate")]: s.readRate ?? 0,
          };
        }),
    [items, t],
  );
  const volumeData = useMemo(
    () =>
      (items ?? [])
        .filter((b) => (b.total_recipients ?? 0) > 0)
        .slice(0, 12)
        .reverse()
        .map((b) => ({
          campaign: b.name.length > 18 ? `${b.name.slice(0, 17)}…` : b.name,
          [t("delivered")]: b.delivered_count ?? 0,
          [t("read")]: b.read_count ?? 0,
          [t("failed")]: b.failed_count ?? 0,
        })),
    [items, t],
  );

  return (
    <div className="space-y-5">
      <div>
        <Link
          href="/broadcasts"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("back")}
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-foreground">{t("title")}</h1>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        <div className="inline-flex rounded-md border border-border p-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={cn(
                "rounded px-2.5 py-1 text-xs font-medium",
                range === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {r === 0 ? t("allTime") : t("lastDays", { days: r })}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="font-medium text-foreground">{t("errorTitle")}</p>
          <p className="mt-1 font-mono text-xs text-red-500">{error}</p>
        </div>
      )}

      {/* Performance cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi icon={Users} label={t("recipients")} value={totals?.recipients} />
        <Kpi icon={Send} label={t("submitted")} value={totals?.submitted} />
        <Kpi icon={CheckCheck} label={t("delivered")} value={totals?.delivered} sub={totals && formatRate(totals.deliveryRate)} />
        <Kpi icon={Eye} label={t("read")} value={totals?.read} sub={totals && formatRate(totals.readRate)} />
        <Kpi icon={XCircle} label={t("failed")} value={totals?.failed} sub={totals && formatRate(totals.failureRate)} danger />
        <Kpi icon={BarChart3} label={t("campaigns")} value={items?.length} />
      </div>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {t("ratesNote")}
      </p>

      {items && items.length === 0 && !error ? (
        <div className="rounded-xl border border-dashed border-border bg-card/50 px-6 py-12 text-center">
          <p className="text-sm font-medium text-foreground">{t("emptyTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("emptyBody")}</p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title={t("ratesChart")} hint={t("ratesChartHint")} loading={!items}>
              {chartData.length > 0 ? (
                <BarChart
                  className="h-64"
                  data={chartData}
                  index="campaign"
                  categories={[t("deliveryRate"), t("readRate")]}
                  colors={["emerald", "blue"]}
                  valueFormatter={(v) => `${v}%`}
                  maxValue={100}
                  yAxisWidth={44}
                />
              ) : (
                <NoData text={t("noSendsYet")} />
              )}
            </ChartCard>
            <ChartCard title={t("volumeChart")} hint={t("volumeChartHint")} loading={!items}>
              {volumeData.length > 0 ? (
                <BarChart
                  className="h-64"
                  data={volumeData}
                  index="campaign"
                  categories={[t("delivered"), t("read"), t("failed")]}
                  colors={["emerald", "blue", "pink"]}
                  valueFormatter={(v) => v.toLocaleString()}
                  yAxisWidth={44}
                />
              ) : (
                <NoData text={t("noSendsYet")} />
              )}
            </ChartCard>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {/* Campaign history */}
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <p className="border-b border-border px-4 py-3 text-sm font-semibold text-foreground">{t("history")}</p>
              {!items ? (
                <div className="space-y-2 p-4">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-10 animate-pulse rounded bg-muted/40" />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead className="text-xs text-muted-foreground">
                      <tr className="border-b border-border">
                        <th className="px-4 py-2 text-left font-medium">{t("campaign")}</th>
                        <th className="px-3 py-2 text-right font-medium">{t("recipients")}</th>
                        <th className="px-3 py-2 text-right font-medium">{t("deliveryRate")}</th>
                        <th className="px-3 py-2 text-right font-medium">{t("readRate")}</th>
                        <th className="px-4 py-2 text-right font-medium">{t("failed")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {items.map((b) => {
                        const s = campaignStats(b);
                        return (
                          <tr key={b.id} className="hover:bg-muted/30">
                            <td className="px-4 py-2.5">
                              <Link href={`/broadcasts/${b.id}`} className="font-medium text-foreground hover:text-primary">
                                {b.name}
                              </Link>
                              <p className="text-xs text-muted-foreground">{format(new Date(b.created_at), "d MMM yyyy")}</p>
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{s.recipients.toLocaleString()}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{formatRate(s.deliveryRate)}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{formatRate(s.readRate)}</td>
                            <td className={cn("px-4 py-2.5 text-right tabular-nums", s.failed > 0 && "text-red-500")}>
                              {s.failed.toLocaleString()}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{t("recipientLevelNote")}</p>
            </div>

            {/* Failure reasons */}
            <div className="rounded-xl border border-border bg-card">
              <p className="border-b border-border px-4 py-3 text-sm font-semibold text-foreground">{t("failureReasons")}</p>
              <div className="p-4">
                {failures === null ? (
                  <div className="space-y-2">
                    {[0, 1].map((i) => (
                      <div key={i} className="h-8 animate-pulse rounded bg-muted/40" />
                    ))}
                  </div>
                ) : failures.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noFailures")}</p>
                ) : (
                  <ul className="space-y-3">
                    {failures.map((f) => {
                      const max = failures[0].count || 1;
                      return (
                        <li key={f.reason}>
                          <div className="flex items-start justify-between gap-3 text-xs">
                            <span className="line-clamp-2 text-foreground">{f.reason}</span>
                            <span className="shrink-0 font-medium tabular-nums text-red-500">{f.count}</span>
                          </div>
                          <div className="mt-1 h-1 rounded-full bg-muted">
                            <div className="h-1 rounded-full bg-red-500/70" style={{ width: `${(f.count / max) * 100}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  sub,
  danger,
}: {
  icon: typeof Users;
  label: string;
  value: number | undefined;
  sub?: string | null;
  danger?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      {value === undefined ? (
        <div className="mt-2 h-6 w-14 animate-pulse rounded bg-muted" />
      ) : (
        <p className={cn("mt-1 text-xl font-semibold tabular-nums text-foreground", danger && value > 0 && "text-red-500")}>
          {value.toLocaleString()}
          {sub && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{sub}</span>}
        </p>
      )}
    </div>
  );
}

function ChartCard({
  title,
  hint,
  loading,
  children,
}: {
  title: string;
  hint: string;
  loading: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <p className="mb-3 text-xs text-muted-foreground">{hint}</p>
      {loading ? <div className="h-64 animate-pulse rounded bg-muted/30" /> : children}
    </div>
  );
}

function NoData({ text }: { text: string }) {
  return <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">{text}</div>;
}
