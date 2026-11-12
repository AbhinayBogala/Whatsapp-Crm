"use client";

import { Fragment, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Loader2,
  Search,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  PlatformAccount,
  PlatformOverview,
  WhatsappAccess,
} from "@/lib/platform/admin";
import type { InviteNode } from "@/lib/platform/invite-tree";

type AccessFilter = "all" | WhatsappAccess;

const FILTERS: readonly AccessFilter[] = [
  "all",
  "pending",
  "granted",
  "revoked",
] as const;

// Fixed locale + UTC so the server render and the browser agree
// (a local-timezone format would trip a hydration mismatch).
const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : DATE_FORMAT.format(date);
}

const ACCESS_BADGE: Record<WhatsappAccess, string> = {
  pending: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300",
  granted: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300",
  revoked: "border-destructive/40 bg-destructive/10 text-destructive",
};

export function PlatformAccounts({ overview }: { overview: PlatformOverview }) {
  const t = useTranslations("PlatformAdmin");
  const router = useRouter();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AccessFilter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.accounts.filter((account) => {
      if (filter !== "all" && account.whatsappAccess !== filter) return false;
      if (!q) return true;
      return [account.name, account.owner?.name, account.owner?.email]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(q));
    });
  }, [overview.accounts, query, filter]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const setAccess = async (account: PlatformAccount, access: WhatsappAccess) => {
    setBusyId(account.id);
    try {
      const res = await fetch(`/api/admin/accounts/${account.id}/access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ whatsapp_access: access }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        toast.error(payload?.error || t("updateFailed"));
        return;
      }
      toast.success(
        access === "granted"
          ? t("grantedToast", { name: account.name })
          : t("revokedToast", { name: account.name }),
      );
      router.refresh();
    } catch {
      toast.error(t("updateFailed"));
    } finally {
      setBusyId(null);
    }
  };

  const stats = [
    { label: t("statAccounts"), value: overview.totals.accounts },
    { label: t("statUsers"), value: overview.totals.users },
    { label: t("statPending"), value: overview.totals.pendingAccess },
    { label: t("statConnected"), value: overview.totals.whatsappConnected },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("description")}</p>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-xl border border-border bg-card px-4 py-3"
          >
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
              {stat.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchPlaceholder")}
            className="pl-8"
          />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("filterLabel")}>
          {FILTERS.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={filter === value ? "default" : "outline"}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {t(`filter.${value}`)}
            </Button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead>{t("colAccount")}</TableHead>
              <TableHead>{t("colSignedUp")}</TableHead>
              <TableHead className="text-right">{t("colMembers")}</TableHead>
              <TableHead>{t("colWhatsapp")}</TableHead>
              <TableHead>{t("colAccess")}</TableHead>
              <TableHead>{t("colLastActive")}</TableHead>
              <TableHead className="text-right">{t("colActions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={8}
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  {overview.accounts.length === 0 ? t("empty") : t("noMatches")}
                </TableCell>
              </TableRow>
            ) : (
              visible.map((account) => {
                const isOpen = expanded.has(account.id);
                const busy = busyId === account.id;
                return (
                  <Fragment key={account.id}>
                    <TableRow>
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => toggle(account.id)}
                          aria-expanded={isOpen}
                          aria-label={t("toggleChain", { name: account.name })}
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          {isOpen ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4" />
                          )}
                        </button>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-foreground">
                          {account.name}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {account.owner?.email || t("noOwner")}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {formatDate(account.createdAt) ?? "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {account.memberCount}
                      </TableCell>
                      <TableCell>
                        {account.whatsappStatus === "connected" ? (
                          <Badge variant="outline" className={ACCESS_BADGE.granted}>
                            {t("waConnected")}
                          </Badge>
                        ) : account.whatsappStatus === "disconnected" ? (
                          <Badge variant="outline" className={ACCESS_BADGE.pending}>
                            {t("waDisconnected")}
                          </Badge>
                        ) : (
                          <span className="text-sm text-muted-foreground">
                            {t("waNotLinked")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={ACCESS_BADGE[account.whatsappAccess]}
                        >
                          {t(`access.${account.whatsappAccess}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {formatDate(account.lastSignInAt) ?? t("never")}
                      </TableCell>
                      <TableCell className="text-right">
                        {account.whatsappAccess === "granted" ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setAccess(account, "revoked")}
                          >
                            {busy ? (
                              <Loader2 className="animate-spin" />
                            ) : (
                              <X />
                            )}
                            {t("revoke")}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => setAccess(account, "granted")}
                          >
                            {busy ? (
                              <Loader2 className="animate-spin" />
                            ) : (
                              <Check />
                            )}
                            {t("grant")}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                    {isOpen && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell />
                        <TableCell colSpan={7} className="whitespace-normal pb-5">
                          <InviteChain account={account} />
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function InviteChain({ account }: { account: PlatformAccount }) {
  const t = useTranslations("PlatformAdmin");

  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("chainTitle")}
        </h3>
        {account.tree.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("chainEmpty")}</p>
        ) : (
          <ul className="space-y-1">
            {account.tree.map((node) => (
              <ChainNode key={node.userId} node={node} depth={0} />
            ))}
          </ul>
        )}
      </div>

      {account.pendingInvites.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("pendingTitle")}
          </h3>
          <ul className="space-y-1.5">
            {account.pendingInvites.map((invite) => (
              <li
                key={invite.id}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
              >
                <Clock className="size-3.5 shrink-0 text-amber-500" />
                <span className="text-foreground">
                  {invite.label || t("pendingUnlabelled")}
                </span>
                <Badge variant="outline">{t(`role.${invite.role}`)}</Badge>
                <span className="text-xs text-muted-foreground">
                  {invite.invitedByName
                    ? t("pendingBy", {
                        name: invite.invitedByName,
                        date: formatDate(invite.expiresAt) ?? "—",
                      })
                    : t("pendingExpires", {
                        date: formatDate(invite.expiresAt) ?? "—",
                      })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ChainNode({ node, depth }: { node: InviteNode; depth: number }) {
  const t = useTranslations("PlatformAdmin");
  const joined = formatDate(node.joinedAt);

  return (
    <li>
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
        // Indent grows with depth; capped so a very deep chain still
        // fits a phone-width row instead of running off the edge.
        style={{ paddingLeft: `${Math.min(depth, 8) * 20}px` }}
      >
        {depth > 0 && (
          <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className={cn("text-foreground", depth === 0 && "font-medium")}>
          {node.name}
        </span>
        <Badge variant="outline">{t(`role.${node.role}`)}</Badge>
        {node.email && node.email !== node.name && (
          <span className="text-xs text-muted-foreground">{node.email}</span>
        )}
        {depth > 0 && (
          <span className="text-xs text-muted-foreground">
            {!node.inviterKnown
              ? t("inviterUnknown")
              : joined
                ? t("joinedOn", { date: joined })
                : null}
          </span>
        )}
      </div>
      {node.children.length > 0 && (
        <ul className="mt-1 space-y-1">
          {node.children.map((child) => (
            <ChainNode key={child.userId} node={child} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}
