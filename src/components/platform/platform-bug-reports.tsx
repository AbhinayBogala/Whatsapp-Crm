"use client";

import { useCallback, useEffect, useState } from "react";
import { Bug, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { BugStatus } from "@/lib/bug-reports";
import { notifyBugReportsChanged } from "@/hooks/use-open-bug-reports";

interface Report {
  id: string;
  account_name: string | null;
  reporter_name: string | null;
  reporter_email: string | null;
  title: string;
  body: string;
  page_url: string | null;
  user_agent: string | null;
  status: BugStatus;
  created_at: string;
  attachments: { path: string; type: "image" | "video"; name: string; url: string | null }[];
}

const STATUS_CLASS: Record<BugStatus, string> = {
  open: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
  in_progress: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  resolved: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
};

const SELECT_CLASS =
  "h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";

/** Master control: problems users reported, newest first. */
export function PlatformBugReports() {
  const t = useTranslations("PlatformAdmin.bugs");
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(true);
  const [reports, setReports] = useState<Report[]>([]);
  const [filter, setFilter] = useState<"active" | "all">("active");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/bug-reports");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "");
      setReady(data.ready !== false);
      setReports(data.reports ?? []);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const setStatus = async (id: string, status: BugStatus) => {
    const prev = reports;
    setReports(reports.map((r) => (r.id === id ? { ...r, status } : r)));
    const res = await fetch("/api/admin/bug-reports", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    if (!res.ok) {
      setReports(prev);
      toast.error(t("updateFailed"));
      return;
    }
    notifyBugReportsChanged();
  };

  const shown = filter === "all" ? reports : reports.filter((r) => r.status !== "resolved");
  const openCount = reports.filter((r) => r.status === "open").length;

  return (
    <section id="bug-reports" className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Bug className="h-4 w-4 text-primary" />
            {t("title")}
            {openCount > 0 && (
              <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {openCount}
              </span>
            )}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("description")}</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as "active" | "all")}
            className={SELECT_CLASS}
            aria-label={t("filter")}
          >
            <option value="active">{t("filterActive")}</option>
            <option value="all">{t("filterAll")}</option>
          </select>
          <Button variant="outline" size="sm" onClick={load} disabled={loading} className="h-8 gap-1.5">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            {t("refresh")}
          </Button>
        </div>
      </div>

      {!ready && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t("notReady")}
        </p>
      )}

      {ready && !loading && shown.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
      )}

      <div className="space-y-3">
        {shown.map((r) => (
          <article key={r.id} className="space-y-2 rounded-lg border border-border bg-background p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{r.title}</h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {[r.reporter_name, r.reporter_email, r.account_name].filter(Boolean).join(" · ")}
                  {" · "}
                  {new Date(r.created_at).toLocaleString()}
                </p>
              </div>
              <select
                value={r.status}
                onChange={(e) => setStatus(r.id, e.target.value as BugStatus)}
                className={cn(SELECT_CLASS, "font-medium", STATUS_CLASS[r.status])}
                aria-label={t("status")}
              >
                <option value="open">{t("statusOpen")}</option>
                <option value="in_progress">{t("statusInProgress")}</option>
                <option value="resolved">{t("statusResolved")}</option>
              </select>
            </div>

            {r.body && (
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
                {r.body}
              </p>
            )}

            {r.attachments.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {r.attachments.map((a) =>
                  a.url ? (
                    a.type === "image" ? (
                      <a key={a.path} href={a.url} target="_blank" rel="noopener noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={a.url}
                          alt={a.name}
                          className="h-28 w-full rounded-md border border-border object-cover"
                        />
                      </a>
                    ) : (
                      <video
                        key={a.path}
                        src={a.url}
                        controls
                        className="h-28 w-full rounded-md border border-border bg-black object-contain"
                      />
                    )
                  ) : (
                    <span key={a.path} className="text-xs text-muted-foreground">{a.name}</span>
                  ),
                )}
              </div>
            )}

            {(r.page_url || r.user_agent) && (
              <div className="space-y-0.5 text-[11px] text-muted-foreground">
                {r.page_url && (
                  <a
                    href={r.page_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 hover:text-foreground [overflow-wrap:anywhere]"
                  >
                    <ExternalLink className="size-3 shrink-0" />
                    {r.page_url}
                  </a>
                )}
                {r.user_agent && <p className="[overflow-wrap:anywhere]">{r.user_agent}</p>}
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
