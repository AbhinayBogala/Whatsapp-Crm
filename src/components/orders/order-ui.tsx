"use client";

import { useState } from "react";
import { BadgeCheck, Copy, CreditCard, Loader2, RotateCw, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { canRequestPayment } from "@/lib/payments/rules";
import { cn } from "@/lib/utils";
import type { Order, OrderPaymentStatus, OrderStatus } from "@/types";

export const ORDER_STATUS_STYLE: Record<OrderStatus, string> = {
  new: "bg-sky-500/15 text-sky-600 dark:text-sky-300",
  confirmed: "bg-violet-500/15 text-violet-600 dark:text-violet-300",
  packed: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300",
  shipped: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  delivered: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  cancelled: "bg-muted text-muted-foreground",
};

export const PAYMENT_STATUS_STYLE: Record<OrderPaymentStatus, string> = {
  unpaid: "bg-muted text-muted-foreground",
  link_sent: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  paid: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  expired: "bg-red-500/10 text-red-600 dark:text-red-400",
  cancelled: "bg-muted text-muted-foreground",
  refunded: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
};

export function OrderStatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  const t = useTranslations("Commerce.status");
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium", ORDER_STATUS_STYLE[status], className)}>
      {t(status)}
    </span>
  );
}

export function PaymentStatusBadge({ status, className }: { status: OrderPaymentStatus; className?: string }) {
  const t = useTranslations("Orders.paymentStatus");
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", PAYMENT_STATUS_STYLE[status], className)}
    >
      {status === "paid" && <BadgeCheck className="h-3 w-3" />}
      {t(status)}
    </span>
  );
}

type PaymentAction = "send" | "mark_paid" | "cancel";

/** Call the order payment API; returns the updated order, or null on error. */
export function usePaymentAction(onOrder: (order: Order) => void) {
  const t = useTranslations("Orders.actions");
  const [busy, setBusy] = useState<PaymentAction | null>(null);

  async function run(orderId: string, action: PaymentAction, notify?: boolean) {
    setBusy(action);
    try {
      const res = await fetch(`/api/orders/${orderId}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(notify !== undefined ? { notify } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("failed"));
        return null;
      }
      if (data.order) onOrder(data.order as Order);
      if (action === "send") {
        if (data.sent) toast.success(data.via === "template" ? t("linkSentTemplate") : t("linkSent"));
        else toast.warning(t("linkMadeNotSent", { reason: data.sendError ?? "" }), { duration: 10_000 });
      } else if (action === "mark_paid") {
        toast.success(data.notified ? t("markedPaidNotified") : t("markedPaid"));
        if (data.notifyError) toast.warning(t("thanksNotSent", { reason: data.notifyError }), { duration: 8_000 });
      } else {
        toast.success(t("linkCancelled"));
      }
      return data.order as Order;
    } catch {
      toast.error(t("failed"));
      return null;
    } finally {
      setBusy(null);
    }
  }

  return { busy, run };
}

/**
 * Payment buttons for an order: send (or resend) the payment link, copy
 * it, mark paid, or stop the open link.
 */
export function PaymentActions({
  order,
  onOrder,
  canAct,
  compact = false,
}: {
  order: Order;
  onOrder: (order: Order) => void;
  canAct: boolean;
  compact?: boolean;
}) {
  const t = useTranslations("Orders.actions");
  const { busy, run } = usePaymentAction(onOrder);
  const status = order.payment_status ?? "unpaid";
  const payable = canRequestPayment({ ...order, total: Number(order.total ?? 0) });
  const size = compact ? "xs" : "sm";

  if (!canAct) return null;

  return (
    <div className={cn("flex flex-wrap gap-1.5", compact && "gap-1")}>
      {payable && (
        <Button size={size} onClick={() => void run(order.id, "send")} disabled={busy !== null}>
          {busy === "send" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : status === "link_sent" || status === "expired" ? (
            <RotateCw className="h-3.5 w-3.5" />
          ) : (
            <CreditCard className="h-3.5 w-3.5" />
          )}
          {status === "link_sent" || status === "expired" ? t("resendLink") : t("sendLink")}
        </Button>
      )}
      {status === "link_sent" && order.pay_url && (
        <Button
          size={size}
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText(order.pay_url!).then(() => toast.success(t("copied")));
          }}
        >
          <Copy className="h-3.5 w-3.5" />
          {t("copyLink")}
        </Button>
      )}
      {payable && (
        <Button size={size} variant="outline" onClick={() => void run(order.id, "mark_paid")} disabled={busy !== null}>
          {busy === "mark_paid" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
          {t("markPaid")}
        </Button>
      )}
      {status === "link_sent" && !compact && (
        <Button size={size} variant="ghost" onClick={() => void run(order.id, "cancel")} disabled={busy !== null}>
          <XCircle className="h-3.5 w-3.5" />
          {t("cancelLink")}
        </Button>
      )}
    </div>
  );
}
