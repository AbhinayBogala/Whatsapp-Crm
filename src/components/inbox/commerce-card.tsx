"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ShoppingBag, ShoppingCart, ChevronDown, CreditCard, ExternalLink, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { createClient } from "@/lib/supabase/client";
import { LinkifyText } from "@/lib/inbox/linkify-text";
import { cn } from "@/lib/utils";
import { useCan } from "@/hooks/use-can";
import {
  formatMoney,
  type CommercePayload,
  type OrderPayload,
  type PaymentMessagePayload,
  type ProductMessagePayload,
} from "@/lib/commerce/catalog";
import { ORDER_STATUSES, orderLabel } from "@/lib/payments/rules";
import type { Order, OrderStatus } from "@/types";
import { ORDER_STATUS_STYLE, OrderAddress, PaymentActions, PaymentStatusBadge } from "@/components/orders/order-ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";


/** Product card (sent) or order card (received) inside a chat bubble. */
export function CommerceCard({
  payload,
  isAgent,
  text,
}: {
  payload: CommercePayload;
  isAgent: boolean;
  /** The message text as sent (the bill, the thank-you, …). */
  text?: string | null;
}) {
  if (payload.kind === "order") return <OrderCard order={payload} isAgent={isAgent} />;
  if (payload.kind === "payment") return <PaymentCard payment={payload} isAgent={isAgent} text={text} />;
  return <ProductCard payload={payload} isAgent={isAgent} />;
}

/** The tappable row under a WhatsApp interactive message. */
function ButtonRow({
  isAgent,
  icon,
  children,
  href,
}: {
  isAgent: boolean;
  icon: React.ReactNode;
  children: React.ReactNode;
  href?: string;
}) {
  const cls = cn(
    "-mx-3 -mb-1 mt-2.5 flex items-center justify-center gap-1.5 border-t px-3 pt-2 text-sm font-medium",
    isAgent ? "border-primary-foreground/20 text-primary-foreground" : "border-border text-primary",
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn(cls, "hover:underline")}>
      {icon}
      {children}
    </a>
  ) : (
    <p className={cls}>
      {icon}
      {children}
    </p>
  );
}

/** "Pay now" / "Payment received" message we sent for an order. */
function PaymentCard({
  payment,
  isAgent,
  text,
}: {
  payment: PaymentMessagePayload;
  isAgent: boolean;
  text?: string | null;
}) {
  const t = useTranslations("Commerce.payment");
  const muted = isAgent ? "text-primary-foreground/75" : "text-muted-foreground";
  const label = orderLabel({ id: payment.order_id, order_number: payment.order_number });
  const body = text?.trim();

  // The message as the customer got it: the bill (or thank-you) text,
  // then the "Pay now" button.
  if (body) {
    return (
      <div className="w-72 max-w-full">
        <p className={cn("mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide", muted)}>
          <CreditCard className="h-3.5 w-3.5" />
          {t(payment.purpose)} · {label}
        </p>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
          <LinkifyText text={body} isAgent={isAgent} />
        </p>
        {payment.purpose !== "received" && payment.url && (
          <ButtonRow isAgent={isAgent} href={payment.url} icon={<ExternalLink className="h-3.5 w-3.5" />}>
            {t("payNow")}
          </ButtonRow>
        )}
      </div>
    );
  }

  return (
    <div className="w-60 max-w-full">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
            isAgent ? "bg-primary-foreground/15" : "bg-emerald-500/15 text-emerald-600",
          )}
        >
          <CreditCard className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">{t(payment.purpose)}</p>
          <p className={cn("text-xs", muted)}>{t("forOrder", { order: label })}</p>
        </div>
      </div>
      <p className="mt-2 text-lg font-semibold tabular-nums">{formatMoney(payment.amount, payment.currency)}</p>
      {payment.purpose !== "received" && payment.url && (
        <a
          href={payment.url}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            "mt-2 flex items-center justify-center gap-1.5 rounded-md border py-1.5 text-sm font-medium",
            isAgent ? "border-primary-foreground/25" : "border-border text-primary",
          )}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("payNow")}
        </a>
      )}
    </div>
  );
}

function ProductCard({ payload, isAgent }: { payload: ProductMessagePayload; isAgent: boolean }) {
  const t = useTranslations("Commerce");
  const muted = isAgent ? "text-primary-foreground/75" : "text-muted-foreground";

  if (payload.kind === "product") {
    const p = payload.product;
    const body = payload.body?.trim();
    const description = p.description?.trim();
    return (
      <div className="w-64 max-w-full">
        <div className={cn("overflow-hidden rounded-lg", isAgent ? "bg-primary-foreground/10" : "bg-muted")}>
          {p.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.image_url} alt="" className="aspect-square w-full object-cover" loading="lazy" />
          ) : (
            <div className="flex h-28 items-center justify-center">
              <ShoppingBag className={cn("h-8 w-8", muted)} />
            </div>
          )}
          <div className="space-y-0.5 px-2.5 py-2">
            <p className="line-clamp-2 text-sm font-semibold leading-snug">{p.name || p.product_retailer_id}</p>
            {p.price && <p className="text-sm font-medium tabular-nums">{p.price}</p>}
            {description && description !== body && (
              <p className={cn("line-clamp-3 text-xs leading-snug", muted)}>{description}</p>
            )}
          </div>
        </div>
        {body && (
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">
            <LinkifyText text={body} isAgent={isAgent} />
          </p>
        )}
        <ButtonRow isAgent={isAgent} icon={<ShoppingBag className="h-3.5 w-3.5" />}>
          {t("viewProduct")}
        </ButtonRow>
      </div>
    );
  }

  const products = payload.sections.flatMap((s) => s.products);
  const shown = products.slice(0, 4);
  return (
    <div className="w-64 max-w-full">
      <p className="text-sm font-semibold">{payload.header}</p>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed">
        <LinkifyText text={payload.body} isAgent={isAgent} />
      </p>
      <ul className={cn("mt-2 space-y-1 rounded-lg p-2", isAgent ? "bg-primary-foreground/10" : "bg-muted")}>
        {shown.map((p) => (
          <li key={p.product_retailer_id} className="flex items-center gap-2 text-xs">
            {p.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.image_url} alt="" className="h-7 w-7 shrink-0 rounded object-cover" loading="lazy" />
            ) : (
              <ShoppingBag className={cn("h-4 w-4 shrink-0", muted)} />
            )}
            <span className="min-w-0 flex-1 truncate">{p.name || p.product_retailer_id}</span>
            {p.price && <span className={cn("shrink-0", muted)}>{p.price}</span>}
          </li>
        ))}
        {products.length > shown.length && (
          <li className={cn("text-xs", muted)}>{t("moreProducts", { count: products.length - shown.length })}</li>
        )}
      </ul>
      <ButtonRow isAgent={isAgent} icon={<ShoppingBag className="h-3.5 w-3.5" />}>
        {t("viewItems", { count: products.length })}
      </ButtonRow>
    </div>
  );
}

/**
 * Orders already loaded in this tab, so a card that is drawn again (when
 * the chat is reopened or the list re-renders) shows straight away.
 */
const orderRows = new Map<string, Order>();

function OrderCard({ order, isAgent }: { order: OrderPayload; isAgent: boolean }) {
  const t = useTranslations("Commerce");
  const canEdit = useCan("manage-workspace");
  const [row, setRowState] = useState<Order | null>(() => (order.order_id ? (orderRows.get(order.order_id) ?? null) : null));
  // Not found (deleted, or before migration 065): stop waiting for it.
  const [missing, setMissing] = useState(false);
  const loading = !!order.order_id && !row && !missing;
  const setRow = (next: Order) => {
    orderRows.set(next.id, next);
    setRowState(next);
  };
  const status = row?.status ?? null;
  const [saving, setSaving] = useState(false);
  const muted = isAgent ? "text-primary-foreground/75" : "text-muted-foreground";

  useEffect(() => {
    if (!order.order_id) return;
    let cancelled = false;
    const supabase = createClient();
    const fetchRow = () =>
      void supabase
        .from("orders")
        .select("*")
        .eq("id", order.order_id!)
        .maybeSingle()
        .then(({ data }) => {
          if (cancelled) return;
          if (data) {
            orderRows.set((data as Order).id, data as Order);
            setRowState(data as Order);
          } else setMissing(true);
        });
    fetchRow();
    // A payment can come in while the chat is open in another tab: look
    // again when the team comes back to this one.
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchRow();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [order.order_id]);

  async function changeStatus(next: OrderStatus) {
    if (!order.order_id || !row || next === status) return;
    const previous = row;
    setRow({ ...row, status: next });
    setSaving(true);
    const res = await fetch(`/api/orders/${order.order_id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      setRow(previous);
      toast.error(t("statusFailed"));
      return;
    }
    const data = await res.json().catch(() => null);
    if (data?.order) setRow(data.order as Order);
  }

  const count = order.items.reduce((n, i) => n + i.quantity, 0);

  return (
    <div className="w-72 max-w-full">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
          <ShoppingCart className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {t("orderTitle")}
            {row && <span className={cn("ml-1 font-normal", muted)}>{orderLabel(row)}</span>}
          </p>
          <p className={cn("text-xs", muted)}>{t("itemCount", { count })}</p>
        </div>
        {loading && <span className={cn("h-5 w-16 shrink-0 animate-pulse rounded-full", isAgent ? "bg-primary-foreground/15" : "bg-muted")} />}
        {order.order_id && status && (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!canEdit || saving}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium disabled:cursor-default",
                ORDER_STATUS_STYLE[status],
              )}
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              {t(`status.${status}`)}
              {canEdit && <ChevronDown className="h-3 w-3" />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-border bg-popover">
              {ORDER_STATUSES.map((s) => (
                <DropdownMenuItem key={s} onClick={() => void changeStatus(s)} className="text-sm">
                  {t(`status.${s}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <ul
        className={cn(
          "mt-2.5 divide-y rounded-lg",
          isAgent ? "divide-primary-foreground/15 bg-primary-foreground/10" : "divide-border bg-muted",
        )}
      >
        {order.items.map((item, i) => {
          const currency = item.currency || order.currency || "INR";
          return (
            <li key={`${item.product_retailer_id}-${i}`} className="flex items-start gap-2 px-2.5 py-2">
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-sm font-medium leading-snug">
                  {item.name || item.product_retailer_id}
                </span>
                <span className={cn("block text-xs tabular-nums", muted)}>
                  {t("qtyEach", { qty: item.quantity, price: formatMoney(item.item_price, currency) })}
                </span>
              </span>
              <span className="shrink-0 text-sm font-medium tabular-nums">
                {formatMoney(item.item_price * item.quantity, currency)}
              </span>
            </li>
          );
        })}
      </ul>

      {order.currency && (() => {
        // The saved order adds the shop's delivery charge to the cart.
        const fee = Number(row?.delivery_fee ?? 0);
        const total = row?.total != null ? Number(row.total) : order.total;
        const gst = row?.gst_mode === "inclusive" || row?.gst_mode === "exclusive" ? Number(row.gst_amount ?? 0) : 0;
        const gstOnTop = row?.gst_mode === "exclusive" ? gst : 0;
        const discount = Number(row?.discount_amount ?? 0);
        return (
          <div className="mt-2 space-y-0.5 px-0.5">
            {(fee > 0 || gstOnTop > 0 || discount > 0) && (
              <>
                <p className={cn("flex justify-between text-xs", muted)}>
                  <span>{t("subtotal")}</span>
                  <span className="tabular-nums">{formatMoney(total - fee - gstOnTop + discount, order.currency)}</span>
                </p>
                {discount > 0 && (
                  <p className={cn("flex justify-between text-xs", muted)}>
                    <span>
                      {t("discount")}
                      {row?.discount_code ? ` (${row.discount_code})` : ""}
                    </span>
                    <span className="tabular-nums">−{formatMoney(discount, order.currency)}</span>
                  </p>
                )}
                {fee > 0 && (
                  <p className={cn("flex justify-between text-xs", muted)}>
                    <span>{t("delivery")}</span>
                    <span className="tabular-nums">{formatMoney(fee, order.currency)}</span>
                  </p>
                )}
              </>
            )}
            {gst > 0 && (
              <p className={cn("flex justify-between text-xs", muted)}>
                <span>{row?.gst_mode === "inclusive" ? t("gstIncluded") : t("gst")}</span>
                <span className="tabular-nums">{formatMoney(gst, order.currency)}</span>
              </p>
            )}
            <p className="flex items-baseline justify-between text-sm font-semibold">
              <span>{t("total")}</span>
              {loading ? (
                <span className={cn("h-5 w-20 animate-pulse rounded", isAgent ? "bg-primary-foreground/15" : "bg-muted")} />
              ) : (
                <span className="text-base tabular-nums">{formatMoney(total, order.currency)}</span>
              )}
            </p>
          </div>
        );
      })()}
      {order.text && (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">
          <LinkifyText text={order.text} isAgent={isAgent} />
        </p>
      )}
      {loading && (
        // Same height as the payment row below, so nothing jumps when it loads.
        <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2" aria-hidden>
          <div className={cn("h-5 w-20 animate-pulse rounded-full", isAgent ? "bg-primary-foreground/15" : "bg-muted")} />
          <div className="flex gap-1">
            <div className={cn("h-6 w-32 animate-pulse rounded-md", isAgent ? "bg-primary-foreground/15" : "bg-muted")} />
            <div className={cn("h-6 w-20 animate-pulse rounded-md", isAgent ? "bg-primary-foreground/15" : "bg-muted")} />
          </div>
        </div>
      )}
      {row && (
        <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
          <div className="flex items-center justify-between gap-2">
            <PaymentStatusBadge status={row.payment_status ?? "unpaid"} />
            <Link href={`/orders?o=${row.id}`} className={cn("text-xs underline-offset-2 hover:underline", muted)}>
              {t("openOrder")}
            </Link>
          </div>
          <PaymentActions order={row} onOrder={setRow} canAct={canEdit} compact />
          <div className="border-t border-border/60 pt-1.5">
            <OrderAddress order={row} onOrder={setRow} canAct={canEdit} compact />
          </div>
        </div>
      )}
    </div>
  );
}
