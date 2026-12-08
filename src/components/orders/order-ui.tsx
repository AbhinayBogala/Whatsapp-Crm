"use client";

import { useState } from "react";
import { BadgeCheck, Clock, Copy, CreditCard, Loader2, MapPin, Pencil, RotateCw, Send, XCircle } from "lucide-react";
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
import { ADDRESS_FIELDS, type AddressField, type ShippingAddress } from "@/lib/orders/address";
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

// ── Delivery address (migration 084) ─────────────────────────────

const ADDRESS_INPUTS: { key: AddressField; wide?: boolean }[] = [
  { key: "name" },
  { key: "phone" },
  { key: "house", wide: true },
  { key: "area", wide: true },
  { key: "landmark", wide: true },
  { key: "city" },
  { key: "state" },
  { key: "pincode" },
];

/**
 * The order's delivery address: shown with copy / edit, or "waiting for
 * the customer", with buttons to ask on WhatsApp or type it in.
 */
export function OrderAddress({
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
  const t = useTranslations("Orders.address");
  const [busy, setBusy] = useState<"request" | "save" | null>(null);
  const [editing, setEditing] = useState(false);
  const address = order.shipping_address ?? null;
  const status = order.address_status ?? (address ? "received" : "none");
  const size = compact ? "xs" : "sm";

  async function post(body: Record<string, unknown>, kind: "request" | "save"): Promise<boolean> {
    setBusy(kind);
    try {
      const res = await fetch(`/api/orders/${order.id}/address`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("failed"));
        return false;
      }
      if (data.order) onOrder(data.order as Order);
      toast.success(kind === "request" ? t("asked") : t("saved"));
      return true;
    } catch {
      toast.error(t("failed"));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const text = address ? [address.name, address.phone, address.full].filter(Boolean).join("\n") : "";

  return (
    <div className={cn("space-y-1.5", compact && "text-xs")}>
      {address ? (
        <div className={cn("flex items-start gap-1.5", !compact && "rounded-lg border border-border p-2.5")}>
          <MapPin className={cn("mt-0.5 shrink-0 text-primary", compact ? "h-3 w-3" : "h-4 w-4")} />
          <p className={cn("min-w-0 flex-1 whitespace-pre-line break-words", compact ? "line-clamp-3" : "text-sm")}>{text}</p>
          <button
            type="button"
            title={t("copy")}
            aria-label={t("copy")}
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success(t("copied")))}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <p className={cn("flex items-center gap-1.5", compact ? "opacity-80" : "text-sm text-muted-foreground")}>
          {status === "requested" ? <Clock className="h-3.5 w-3.5 text-amber-500" /> : <MapPin className="h-3.5 w-3.5" />}
          {status === "requested" ? t("waiting") : t("none")}
        </p>
      )}

      {canAct && (
        <div className="flex flex-wrap gap-1">
          {!address && order.conversation_id && (
            <Button size={size} variant="outline" disabled={busy !== null} onClick={() => void post({ action: "request" }, "request")}>
              {busy === "request" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {status === "requested" ? t("askAgain") : t("ask")}
            </Button>
          )}
          {address && order.conversation_id && !compact && (
            <Button size={size} variant="ghost" disabled={busy !== null} onClick={() => void post({ action: "request", new: true }, "request")}>
              {busy === "request" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {t("askNew")}
            </Button>
          )}
          <Button size={size} variant="ghost" disabled={busy !== null} onClick={() => setEditing(true)}>
            <Pencil className="h-3.5 w-3.5" />
            {address ? t("edit") : t("type")}
          </Button>
        </div>
      )}

      {editing && (
        <AddressDialog
          initial={address}
          saving={busy === "save"}
          onClose={() => setEditing(false)}
          onSave={async (value) => {
            if (await post({ action: "save", address: value }, "save")) setEditing(false);
          }}
        />
      )}
    </div>
  );
}

function AddressDialog({
  initial,
  saving,
  onClose,
  onSave,
}: {
  initial: ShippingAddress | null;
  saving: boolean;
  onClose: () => void;
  onSave: (value: Partial<ShippingAddress>) => void | Promise<void>;
}) {
  const t = useTranslations("Orders.address");
  const hasFields = !!initial && ADDRESS_FIELDS.some((f) => f !== "name" && f !== "phone" && initial[f]);
  const [value, setValue] = useState<Partial<ShippingAddress>>(() => ({
    ...(initial ?? {}),
    // An address kept as typed (no fields) is edited as one text.
    full: hasFields ? "" : (initial?.full ?? ""),
  }));
  const set = (key: keyof ShippingAddress, v: string) => setValue((s) => ({ ...s, [key]: v }));
  const anything = ADDRESS_FIELDS.some((f) => f !== "name" && f !== "phone" && (value[f] ?? "").trim()) || (value.full ?? "").trim();

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogHint")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {ADDRESS_INPUTS.map(({ key, wide }) => (
            <label key={key} className={cn("space-y-1", wide && "col-span-2")}>
              <span className="text-xs font-medium">{t(`field.${key}`)}</span>
              <Input
                value={(value[key] as string | undefined) ?? ""}
                onChange={(e) => set(key, e.target.value)}
                inputMode={key === "pincode" || key === "phone" ? "numeric" : undefined}
                maxLength={key === "pincode" ? 10 : 200}
              />
            </label>
          ))}
          {!hasFields && initial?.full && (
            <label className="col-span-2 space-y-1">
              <span className="text-xs font-medium">{t("field.full")}</span>
              <textarea
                value={value.full ?? ""}
                onChange={(e) => set("full", e.target.value)}
                rows={3}
                className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring"
              />
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void onSave(value)} disabled={saving || !anything}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
