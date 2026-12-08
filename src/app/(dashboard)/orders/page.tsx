"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Download, MessageSquare, Package, Plus, RefreshCw, Search, ShoppingCart, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  OrderStatusBadge,
  OrderAddress,
  PaymentActions,
  PaymentStatusBadge,
} from "@/components/orders/order-ui";
import { useCan } from "@/hooks/use-can";
import { formatMoney } from "@/lib/commerce/catalog";
import { ORDER_STATUSES, orderLabel } from "@/lib/payments/rules";
import { orderSheetRow, SHEET_HEADERS } from "@/lib/orders/sheets";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Order, OrderPaymentStatus, OrderStatus } from "@/types";

const POLL_MS = 20_000;

/** What PATCH /api/orders/[id] reports about stock. */
interface StockReport {
  direction: "take" | "return";
  changes: { name: string; before: number; after: number }[];
  errors: string[];
}
type PaymentFilter = "all" | "unpaid" | "link_sent" | "paid" | "expired" | "cancelled";
const PAYMENT_FILTERS: PaymentFilter[] = ["all", "unpaid", "link_sent", "paid", "expired", "cancelled"];

export default function OrdersPage() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <OrdersInner />
    </Suspense>
  );
}

function OrdersInner() {
  const t = useTranslations("Orders");
  const router = useRouter();
  const params = useSearchParams();
  const canAct = useCan("manage-workspace");
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<OrderStatus | "all">("all");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const openId = params.get("o");

  const load = useCallback(async () => {
    const { data, error: err } = await createClient()
      .from("orders")
      .select("*, contact:contacts(id, name, phone)")
      .order("created_at", { ascending: false })
      .limit(500);
    if (err) setError(err.message);
    else {
      setError(null);
      setOrders((data ?? []) as Order[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [load]);

  const replaceOrder = useCallback((next: Order) => {
    setOrders((prev) => {
      const found = prev.some((o) => o.id === next.id);
      return found ? prev.map((o) => (o.id === next.id ? { ...o, ...next } : o)) : [next, ...prev];
    });
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, "");
    return orders.filter((o) => {
      if (statusFilter !== "all" && o.status !== statusFilter) return false;
      const ps = o.payment_status ?? "unpaid";
      if (paymentFilter !== "all" && ps !== paymentFilter) return false;
      if (!q) return true;
      return (
        String(o.order_number ?? "").includes(q) ||
        (o.contact?.name ?? "").toLowerCase().includes(q) ||
        (o.contact?.phone ?? "").includes(q) ||
        (o.shipping_address?.full ?? "").toLowerCase().includes(q) ||
        (o.shipping_address?.pincode ?? "").includes(q)
      );
    });
  }, [orders, statusFilter, paymentFilter, query]);

  const stats = useMemo(() => {
    const awaiting = orders.filter((o) => o.payment_status === "link_sent" && o.status !== "cancelled");
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const paidMonth = orders.filter((o) => o.payment_status === "paid" && o.paid_at && new Date(o.paid_at) >= monthStart);
    const toShip = orders.filter((o) => (o.status === "confirmed" || o.status === "packed") && o.payment_status === "paid");
    const currency = orders.find((o) => o.currency)?.currency ?? "INR";
    const sum = (list: Order[]) => list.reduce((n, o) => n + Number(o.amount_paid ?? o.total ?? 0), 0);
    return {
      newCount: orders.filter((o) => o.status === "new").length,
      awaitingCount: awaiting.length,
      awaitingAmount: formatMoney(sum(awaiting), currency),
      paidMonth: formatMoney(sum(paidMonth), currency),
      toShip: toShip.length,
    };
  }, [orders]);

  const selected = openId ? (orders.find((o) => o.id === openId) ?? null) : null;
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("o", id);
    else next.delete("o");
    router.replace(`/orders${next.toString() ? `?${next}` : ""}`, { scroll: false });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => downloadCsv(filtered)} disabled={filtered.length === 0}>
            <Download className="h-4 w-4" />
            {t("exportCsv")}
          </Button>
          <Button variant="outline" onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" />
            {t("refresh")}
          </Button>
          {canAct && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              {t("newOrder")}
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label={t("kpiNew")} value={String(stats.newCount)} />
        <Kpi label={t("kpiAwaiting")} value={String(stats.awaitingCount)} sub={stats.awaitingAmount} />
        <Kpi label={t("kpiPaidMonth")} value={stats.paidMonth} />
        <Kpi label={t("kpiToShip")} value={String(stats.toShip)} />
      </div>

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1 scrollbar-none">
          {(["all", ...ORDER_STATUSES] as const).map((s) => (
            <FilterChip key={s} active={statusFilter === s} onClick={() => setStatusFilter(s)}>
              {s === "all" ? t("all") : t(`status.${s}`)}
            </FilterChip>
          ))}
        </div>
        <div className="flex gap-2">
          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value as PaymentFilter)}
            className="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
            aria-label={t("paymentFilter")}
          >
            {PAYMENT_FILTERS.map((p) => (
              <option key={p} value={p}>
                {p === "all" ? t("allPayments") : t(`paymentStatus.${p}`)}
              </option>
            ))}
          </select>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("search")}
              className="h-8 w-56 pl-8"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <ListSkeleton />
      ) : error ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm">
          <p className="font-medium">{t("errorTitle")}</p>
          <p className="mt-1 text-muted-foreground">{t("errorHint")}</p>
          <p className="mt-2 font-mono text-xs text-red-500">{error}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <ShoppingCart className="h-6 w-6" />
          </span>
          <p className="mt-4 font-semibold">{orders.length === 0 ? t("emptyTitle") : t("noMatches")}</p>
          {orders.length === 0 && <p className="mt-1 max-w-md text-sm text-muted-foreground">{t("emptyBody")}</p>}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="hidden grid-cols-[90px_minmax(0,1.6fr)_minmax(0,1fr)_110px_120px_110px] gap-3 border-b border-border px-4 py-2.5 text-xs font-medium text-muted-foreground md:grid">
            <span>{t("colOrder")}</span>
            <span>{t("colCustomer")}</span>
            <span className="text-right">{t("colTotal")}</span>
            <span>{t("colPayment")}</span>
            <span>{t("colStatus")}</span>
            <span className="text-right">{t("colDate")}</span>
          </div>
          <ul className="divide-y divide-border">
            {filtered.map((o) => {
              const items = o.items.reduce((n, i) => n + i.quantity, 0);
              const name = o.contact?.name || o.contact?.phone || "—";
              const total = o.currency ? formatMoney(Number(o.total ?? 0), o.currency) : "—";
              const place = o.shipping_address?.city || o.shipping_address?.pincode;
              const sub = `${t("itemCount", { count: items })}${o.source === "manual" ? ` · ${t("manual")}` : ""}${
                place ? ` · 📍 ${place}` : o.address_status === "requested" ? ` · ${t("address.waitingShort")}` : ""
              }`;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(o.id)}
                    className="w-full px-4 py-3 text-left transition-colors hover:bg-muted/40 active:bg-muted/60"
                  >
                    {/* Phones: two lines — who and how much, then what and where it stands. */}
                    <span className="block md:hidden">
                      <span className="flex items-baseline gap-2">
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{orderLabel(o)}</span>
                        <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{total}</span>
                      </span>
                      <span className="mt-1.5 flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {sub} · {format(new Date(o.created_at), "d MMM, p")}
                        </span>
                        <PaymentStatusBadge status={o.payment_status ?? "unpaid"} />
                        <OrderStatusBadge status={o.status} />
                      </span>
                    </span>
                    {/* Laptop: one row under the column headings. */}
                    <span className="hidden grid-cols-[90px_minmax(0,1.6fr)_minmax(0,1fr)_110px_120px_110px] items-center gap-3 md:grid">
                      <span className="text-sm font-semibold tabular-nums">{orderLabel(o)}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
                      </span>
                      <span className="text-right text-sm font-medium tabular-nums">{total}</span>
                      <span>
                        <PaymentStatusBadge status={o.payment_status ?? "unpaid"} />
                      </span>
                      <span>
                        <OrderStatusBadge status={o.status} />
                      </span>
                      <span className="text-right text-xs text-muted-foreground">
                        {format(new Date(o.created_at), "d MMM, p")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <OrderSheet order={selected} onClose={() => setOpen(null)} onOrder={replaceOrder} canAct={canAct} />
      {creating && (
        <NewOrderDialog
          onClose={() => setCreating(false)}
          onCreated={(o) => {
            replaceOrder(o);
            setCreating(false);
            setOpen(o.id);
          }}
        />
      )}
    </div>
  );
}

/** Download the orders in view as a CSV file (same columns as the Google Sheet). */
function downloadCsv(list: Order[]) {
  const cell = (raw: string) => {
    // Text a customer typed must never run as a spreadsheet formula.
    const v = /^[=@\t\r]|^[+-](?!\d)/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [
    SHEET_HEADERS.join(","),
    ...list.map((o) => {
      const row = orderSheetRow(o);
      return SHEET_HEADERS.map((h) => cell(row[h] ?? "")).join(",");
    }),
  ];
  // BOM so Excel reads ₹ and Telugu correctly.
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `orders-${format(new Date(), "yyyy-MM-dd")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="text-xs text-muted-foreground tabular-nums">{sub}</p>}
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function OrderSheet({
  order,
  onClose,
  onOrder,
  canAct,
}: {
  order: Order | null;
  onClose: () => void;
  onOrder: (o: Order) => void;
  canAct: boolean;
}) {
  const t = useTranslations("Orders");
  const [saving, setSaving] = useState(false);
  const [notify, setNotify] = useState(true);
  const [tracking, setTracking] = useState(order?.tracking_url ?? "");
  const [trackingFor, setTrackingFor] = useState<string | null>(order?.id ?? null);
  if ((order?.id ?? null) !== trackingFor) {
    setTrackingFor(order?.id ?? null);
    setTracking(order?.tracking_url ?? "");
  }

  async function save(patch: { status?: OrderStatus; tracking_url?: string; delivery_fee?: string }) {
    if (!order) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/orders/${order.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...patch, notify }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("actions.failed"));
        return;
      }
      onOrder(data.order as Order);
      if (data.notified) toast.success(t("customerNotified"));
      else toast.success(t("saved"));
      if (data.notifyError) toast.warning(t("notifyFailed", { reason: data.notifyError }), { duration: 8_000 });
      if (data.relink) toast.warning(t("delivery.relink"), { duration: 10_000 });
      const stock = data.stock as StockReport | null | undefined;
      if (stock?.changes?.length) {
        toast.info(
          t(stock.direction === "return" ? "stock.returned" : "stock.taken", {
            list: stock.changes.map((c) => `${c.name} ${c.before} → ${c.after}`).join(", "),
          }),
          { duration: 8_000 },
        );
      }
      if (stock?.errors?.length) {
        toast.warning(t("stock.failed", { reason: stock.errors.join("; ") }), { duration: 10_000 });
      }
    } finally {
      setSaving(false);
    }
  }

  const ps: OrderPaymentStatus = order?.payment_status ?? "unpaid";

  return (
    <Sheet open={!!order} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full border-border p-0 sm:max-w-md">
        {order && (
          <div className="flex h-full flex-col">
            <SheetHeader className="border-b border-border p-4">
              <SheetTitle className="flex items-center gap-2">
                {t("orderTitle", { order: orderLabel(order) })}
                <OrderStatusBadge status={order.status} />
              </SheetTitle>
              <SheetDescription>
                {format(new Date(order.created_at), "d MMM yyyy, p")} ·{" "}
                {order.source === "manual" ? t("sourceManual") : t("sourceWhatsapp")}
              </SheetDescription>
            </SheetHeader>

            <div className="flex-1 space-y-5 overflow-y-auto p-4">
              <section>
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("customer")}</h3>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{order.contact?.name || "—"}</p>
                    <p className="text-xs text-muted-foreground">{order.contact?.phone}</p>
                  </div>
                  {order.conversation_id && (
                    <Link
                      href={`/inbox?c=${order.conversation_id}`}
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      {t("openChat")}
                    </Link>
                  )}
                </div>
              </section>

              <section className="space-y-1.5">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("deliveryAddress")}</h3>
                <OrderAddress order={order} onOrder={onOrder} canAct={canAct} />
              </section>

              <section>
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("items")}</h3>
                <ul className="mt-1.5 divide-y divide-border rounded-lg border border-border">
                  {order.items.map((item, i) => (
                    <li key={`${item.product_retailer_id}-${i}`} className="flex items-baseline gap-2 px-3 py-2 text-sm">
                      <span className="shrink-0 font-medium tabular-nums">{item.quantity}×</span>
                      <span className="min-w-0 flex-1 truncate">{item.name || item.product_retailer_id}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {formatMoney(item.item_price * item.quantity, item.currency || order.currency || "INR")}
                      </span>
                    </li>
                  ))}
                </ul>
                <DeliveryLines
                  order={order}
                  editable={canAct && ps !== "paid"}
                  saving={saving}
                  onSave={(fee) => void save({ delivery_fee: fee })}
                  onOrder={onOrder}
                />
                {order.note && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-muted p-2 text-sm">{order.note}</p>}
                <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Package className="h-3.5 w-3.5" />
                  {order.stock_applied ? t("stock.appliedNote") : t("stock.pendingNote")}{" "}
                  <Link href="/products" className="font-medium text-primary hover:underline">
                    {t("stock.seeProducts")}
                  </Link>
                </p>
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("payment")}</h3>
                  <PaymentStatusBadge status={ps} />
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  {order.payment_provider && <Detail label={t("method")} value={t(`provider.${order.payment_provider}`)} />}
                  {order.link_sent_at && (
                    <Detail label={t("linkSent")} value={formatDistanceToNowStrict(new Date(order.link_sent_at), { addSuffix: true })} />
                  )}
                  {ps === "link_sent" && order.link_expires_at && (
                    <Detail label={t("expires")} value={format(new Date(order.link_expires_at), "d MMM, p")} />
                  )}
                  {order.link_sent_at && <Detail label={t("clicks")} value={String(order.pay_clicks ?? 0)} />}
                  {order.link_sent_at && <Detail label={t("reminders")} value={String(order.reminder_count ?? 0)} />}
                  {order.last_reminder_at && (
                    <Detail label={t("lastReminder")} value={format(new Date(order.last_reminder_at), "d MMM, p")} />
                  )}
                  {ps === "link_sent" && (
                    <Detail
                      label={t("nextReminder")}
                      value={
                        order.next_reminder_at
                          ? `${format(new Date(order.next_reminder_at), "d MMM, p")} (${formatDistanceToNowStrict(new Date(order.next_reminder_at), { addSuffix: true })})`
                          : (order.reminder_count ?? 0) >= 2
                            ? t("remindersDone")
                            : t("remindersStopped")
                      }
                    />
                  )}
                  {order.paid_at && <Detail label={t("paidAt")} value={format(new Date(order.paid_at), "d MMM yyyy, p")} />}
                  {order.amount_paid != null && ps === "paid" && (
                    <Detail label={t("amountPaid")} value={formatMoney(Number(order.amount_paid), order.currency || "INR")} />
                  )}
                  {order.payment_id && <Detail label={t("paymentId")} value={order.payment_id} mono />}
                </dl>
                <PaymentActions order={order} onOrder={onOrder} canAct={canAct} />
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("fulfilment")}</h3>
                <div className="flex flex-wrap gap-1">
                  {ORDER_STATUSES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      disabled={!canAct || saving || s === order.status}
                      onClick={() => void save({ status: s })}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default",
                        s === order.status
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground hover:text-foreground disabled:opacity-60",
                      )}
                    >
                      {t(`status.${s}`)}
                    </button>
                  ))}
                </div>
                {canAct && (
                  <label className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                    <span>
                      {t("notifyCustomer")}
                      <span className="block text-xs text-muted-foreground">{t("notifyHint")}</span>
                    </span>
                    <Switch checked={notify} onCheckedChange={(v) => setNotify(!!v)} />
                  </label>
                )}
                <div className="flex gap-2">
                  <Input
                    value={tracking}
                    onChange={(e) => setTracking(e.target.value)}
                    placeholder={t("trackingPlaceholder")}
                    disabled={!canAct}
                    className="h-8"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canAct || saving || tracking.trim() === (order.tracking_url ?? "")}
                    onClick={() => void save({ tracking_url: tracking.trim() })}
                  >
                    {t("saveTracking")}
                  </Button>
                </div>
              </section>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("truncate text-right", mono && "font-mono")}>{value}</dd>
    </>
  );
}

interface ChatOption {
  conversationId: string;
  name: string | null;
  phone: string | null;
}

interface DraftItem {
  key: number;
  name: string;
  quantity: string;
  price: string;
}

let itemKey = 0;
const blankItem = (): DraftItem => ({ key: itemKey++, name: "", quantity: "1", price: "" });

function NewOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (o: Order) => void }) {
  const t = useTranslations("Orders.new");
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<ChatOption[]>([]);
  const [chat, setChat] = useState<ChatOption | null>(null);
  const [items, setItems] = useState<DraftItem[]>(() => [blankItem()]);
  const [note, setNote] = useState("");
  // Blank: the shop's usual delivery charge (Settings → Payments).
  const [delivery, setDelivery] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const q = search.trim().replace(/[,()%*\\]/g, "");
    if (chat || q.length < 2) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const db = createClient();
      const { data: contacts } = await db
        .from("contacts")
        .select("id, name, phone")
        .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
        .limit(8);
      const list = (contacts ?? []) as { id: string; name: string | null; phone: string | null }[];
      if (list.length === 0) {
        if (!cancelled) setOptions([]);
        return;
      }
      const { data: convs } = await db
        .from("conversations")
        .select("id, contact_id, last_message_at")
        .in("contact_id", list.map((c) => c.id))
        .order("last_message_at", { ascending: false });
      const byContact = new Map<string, string>();
      for (const c of (convs ?? []) as { id: string; contact_id: string }[]) {
        if (!byContact.has(c.contact_id)) byContact.set(c.contact_id, c.id);
      }
      if (!cancelled) {
        setOptions(
          list
            .filter((c) => byContact.has(c.id))
            .map((c) => ({ conversationId: byContact.get(c.id)!, name: c.name, phone: c.phone })),
        );
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, chat]);

  const subtotal = items.reduce((n, i) => n + (Number(i.price) || 0) * (Number(i.quantity) || 0), 0);
  const total = subtotal + (Number(delivery) || 0);

  async function create() {
    if (!chat) {
      toast.error(t("pickCustomer"));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: chat.conversationId,
          items: items
            .filter((i) => i.name.trim() || i.price)
            .map((i) => ({ name: i.name, quantity: Number(i.quantity), price: Number(i.price) })),
          note,
          ...(delivery.trim() !== "" ? { delivery_fee: delivery.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("failed"));
        return;
      }
      toast.success(t("created"));
      onCreated(data.order as Order);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">{t("customer")}</p>
            {chat ? (
              <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm">
                <span className="truncate">
                  {chat.name || chat.phone} <span className="text-muted-foreground">{chat.name ? chat.phone : ""}</span>
                </span>
                <button type="button" className="text-xs text-primary hover:underline" onClick={() => setChat(null)}>
                  {t("change")}
                </button>
              </div>
            ) : (
              <div className="relative">
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("searchCustomer")} autoFocus />
                {search.trim().length >= 2 && (
                  <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-border bg-popover shadow-md">
                    {options.length === 0 ? (
                      <li className="px-3 py-2 text-xs text-muted-foreground">{t("noCustomers")}</li>
                    ) : (
                      options.map((o) => (
                        <li key={o.conversationId}>
                          <button
                            type="button"
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                            onClick={() => setChat(o)}
                          >
                            <span className="truncate">{o.name || o.phone}</span>
                            <span className="shrink-0 text-xs text-muted-foreground">{o.phone}</span>
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div>
            <div className="mb-1 grid grid-cols-[minmax(0,1fr)_64px_96px_28px] gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("item")}</span>
              <span>{t("qty")}</span>
              <span>{t("price")}</span>
              <span />
            </div>
            <div className="space-y-2">
              {items.map((item, idx) => (
                <div key={item.key} className="grid grid-cols-[minmax(0,1fr)_64px_96px_28px] gap-2">
                  <Input
                    value={item.name}
                    onChange={(e) => setItems((p) => p.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))}
                    placeholder={t("itemPlaceholder")}
                    className="h-8"
                  />
                  <Input
                    value={item.quantity}
                    inputMode="numeric"
                    onChange={(e) => setItems((p) => p.map((x, j) => (j === idx ? { ...x, quantity: e.target.value } : x)))}
                    className="h-8"
                  />
                  <Input
                    value={item.price}
                    inputMode="decimal"
                    onChange={(e) => setItems((p) => p.map((x, j) => (j === idx ? { ...x, price: e.target.value } : x)))}
                    placeholder="0.00"
                    className="h-8"
                  />
                  <button
                    type="button"
                    aria-label={t("removeItem")}
                    disabled={items.length === 1}
                    onClick={() => setItems((p) => p.filter((_, j) => j !== idx))}
                    className="flex items-center justify-center text-muted-foreground hover:text-red-500 disabled:opacity-30"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between">
              <Button size="xs" variant="ghost" onClick={() => setItems((p) => [...p, blankItem()])}>
                <Plus className="h-3.5 w-3.5" />
                {t("addItem")}
              </Button>
              <p className="text-sm font-semibold tabular-nums">
                {t("total")}: {total.toFixed(2)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_120px] items-center gap-2">
            <span>
              <span className="block text-sm">{t("delivery")}</span>
              <span className="block text-xs text-muted-foreground">{t("deliveryHint")}</span>
            </span>
            <Input
              value={delivery}
              inputMode="decimal"
              onChange={(e) => setDelivery(e.target.value)}
              placeholder={t("deliveryPlaceholder")}
              className="h-8 text-right"
            />
          </div>

          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("notePlaceholder")} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void create()} disabled={saving || !chat}>
            {t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="h-14 animate-pulse rounded-xl border border-border bg-card" />
      ))}
    </div>
  );
}

/** Subtotal, delivery (editable until paid) and total for one order. */
function DeliveryLines({
  order,
  editable,
  saving,
  onSave,
  onOrder,
}: {
  order: Order;
  editable: boolean;
  saving: boolean;
  onSave: (fee: string) => void;
  onOrder: (o: Order) => void;
}) {
  const t = useTranslations("Orders");
  const currency = order.currency || "INR";
  const fee = Number(order.delivery_fee ?? 0);
  const total = Number(order.total ?? 0);
  // GST as charged on this order: on top (part of the total) or inside the prices.
  const gst = order.gst_mode === "inclusive" || order.gst_mode === "exclusive" ? Number(order.gst_amount ?? 0) : 0;
  const gstOnTop = order.gst_mode === "exclusive" ? gst : 0;
  const discount = Number(order.discount_amount ?? 0);
  const [discounting, setDiscounting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(fee));

  return (
    <dl className="mt-2 space-y-1 text-sm">
      <div className="flex justify-between text-muted-foreground">
        <dt>{t("delivery.subtotal")}</dt>
        <dd className="tabular-nums">{formatMoney(total - fee - gstOnTop + discount, currency)}</dd>
      </div>
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <dt>
          {t("discount.label")}
          {order.discount_code && <span className="ml-1 font-mono text-xs">({order.discount_code})</span>}
        </dt>
        <dd className="flex items-center gap-2">
          <span className={cn("tabular-nums", discount > 0 && "text-emerald-600 dark:text-emerald-400")}>
            {discount > 0 ? `−${formatMoney(discount, currency)}` : t("discount.none")}
          </span>
          {editable && order.status !== "cancelled" && (
            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setDiscounting(true)}>
              {discount > 0 ? t("delivery.change") : t("discount.apply")}
            </button>
          )}
        </dd>
      </div>
      {discounting && (
        <DiscountDialog
          order={order}
          onClose={() => setDiscounting(false)}
          onOrder={(o) => {
            setDiscounting(false);
            onOrder(o);
          }}
        />
      )}
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <dt>{t("delivery.label")}</dt>
        <dd className="flex items-center gap-2">
          {editing ? (
            <>
              <Input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="h-7 w-24 text-right"
                autoFocus
              />
              <Button
                size="xs"
                disabled={saving}
                onClick={() => {
                  onSave(value.trim() === "" ? "0" : value.trim());
                  setEditing(false);
                }}
              >
                {t("delivery.save")}
              </Button>
            </>
          ) : (
            <>
              <span className="tabular-nums">{fee > 0 ? formatMoney(fee, currency) : t("delivery.none")}</span>
              {editable && (
                <button
                  type="button"
                  className="text-xs font-medium text-primary hover:underline"
                  onClick={() => {
                    setValue(String(fee));
                    setEditing(true);
                  }}
                >
                  {t("delivery.change")}
                </button>
              )}
            </>
          )}
        </dd>
      </div>
      {gst > 0 && (
        <div className="flex justify-between text-muted-foreground">
          <dt>{order.gst_mode === "inclusive" ? t("gst.included") : t("gst.label")}</dt>
          <dd className="tabular-nums">{formatMoney(gst, currency)}</dd>
        </div>
      )}
      <div className="flex justify-between border-t border-border pt-1.5 font-semibold">
        <dt>{t("total")}</dt>
        <dd className="tabular-nums">{formatMoney(total, currency)}</dd>
      </div>
    </dl>
  );
}

/** Put a discount on an order: one of the shop's codes, or any amount. */
function DiscountDialog({ order, onClose, onOrder }: { order: Order; onClose: () => void; onOrder: (o: Order) => void }) {
  const t = useTranslations("Orders.discount");
  const currency = order.currency || "INR";
  const [mode, setMode] = useState<"code" | "amount">(order.discount_code || !order.discount_amount ? "code" : "amount");
  const [code, setCode] = useState(order.discount_code ?? "");
  const [amount, setAmount] = useState(order.discount_code ? "" : String(Number(order.discount_amount ?? 0) || ""));
  const [resend, setResend] = useState(order.payment_status === "link_sent" || order.payment_status === "expired");
  const [busy, setBusy] = useState<"apply" | "remove" | null>(null);
  const has = Number(order.discount_amount ?? 0) > 0;

  async function send(body: Record<string, unknown>, which: "apply" | "remove") {
    setBusy(which);
    try {
      const res = await fetch(`/api/orders/${order.id}/discount`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, resend }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("failed"));
        return;
      }
      toast.success(which === "remove" ? t("removed") : t("applied"));
      if (data.resent) toast.success(t("billResent"));
      if (data.resendError) toast.warning(t("resendFailed", { reason: data.resendError }), { duration: 10_000 });
      if (data.relink) toast.warning(t("relink"), { duration: 10_000 });
      onOrder(data.order as Order);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="border-border sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("hint")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {(["code", "amount"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  "rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                  mode === m ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:bg-muted/50",
                )}
              >
                {m === "code" ? t("byCode") : t("byAmount")}
              </button>
            ))}
          </div>
          {mode === "code" ? (
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))}
              placeholder="DIWALI10"
              className="font-mono uppercase"
              autoFocus
            />
          ) : (
            <Input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder={t("amountPlaceholder", { currency })}
              autoFocus
            />
          )}
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
            <span>
              {t("resend")}
              <span className="block text-xs text-muted-foreground">{t("resendHint")}</span>
            </span>
            <Switch checked={resend} onCheckedChange={(v) => setResend(!!v)} />
          </label>
        </div>
        <DialogFooter className="gap-2">
          {has && (
            <Button variant="outline" onClick={() => void send({ remove: true }, "remove")} disabled={busy !== null}>
              {t("remove")}
            </Button>
          )}
          <Button
            onClick={() => void send(mode === "code" ? { code } : { amount }, "apply")}
            disabled={busy !== null || (mode === "code" ? code.length < 3 : !(Number(amount) > 0))}
          >
            {t("applyButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
