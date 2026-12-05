"use client";

import { useEffect, useState } from "react";
import { ShoppingBag, ShoppingCart, ChevronDown, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { useCan } from "@/hooks/use-can";
import {
  formatMoney,
  type CommercePayload,
  type OrderPayload,
  type ProductMessagePayload,
} from "@/lib/commerce/catalog";
import type { OrderStatus } from "@/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const ORDER_STATUSES: OrderStatus[] = ["new", "confirmed", "shipped", "delivered", "cancelled"];

const STATUS_STYLE: Record<OrderStatus, string> = {
  new: "bg-sky-500/15 text-sky-600 dark:text-sky-300",
  confirmed: "bg-violet-500/15 text-violet-600 dark:text-violet-300",
  shipped: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  delivered: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  cancelled: "bg-muted text-muted-foreground",
};

/** Product card (sent) or order card (received) inside a chat bubble. */
export function CommerceCard({
  payload,
  isAgent,
}: {
  payload: CommercePayload;
  isAgent: boolean;
}) {
  if (payload.kind === "order") return <OrderCard order={payload} isAgent={isAgent} />;
  return <ProductCard payload={payload} isAgent={isAgent} />;
}

function ProductCard({ payload, isAgent }: { payload: ProductMessagePayload; isAgent: boolean }) {
  const t = useTranslations("Commerce");
  const muted = isAgent ? "text-primary-foreground/75" : "text-muted-foreground";

  if (payload.kind === "product") {
    const p = payload.product;
    return (
      <div className="w-60 max-w-full">
        <div className={cn("overflow-hidden rounded-lg", isAgent ? "bg-primary-foreground/10" : "bg-muted")}>
          {p.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={p.image_url} alt="" className="h-36 w-full object-cover" loading="lazy" />
          ) : (
            <div className="flex h-24 items-center justify-center">
              <ShoppingBag className={cn("h-8 w-8", muted)} />
            </div>
          )}
          <div className="p-2">
            <p className="truncate text-sm font-semibold">{p.name || p.product_retailer_id}</p>
            {p.price && <p className={cn("text-xs", muted)}>{p.price}</p>}
          </div>
        </div>
        {payload.body && <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{payload.body}</p>}
        <p className={cn("mt-1.5 flex items-center justify-center gap-1 text-xs font-medium", muted)}>
          <ShoppingBag className="h-3.5 w-3.5" />
          {t("viewProduct")}
        </p>
      </div>
    );
  }

  const products = payload.sections.flatMap((s) => s.products);
  const shown = products.slice(0, 4);
  return (
    <div className="w-64 max-w-full">
      <p className="text-sm font-semibold">{payload.header}</p>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{payload.body}</p>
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
      <p className={cn("mt-1.5 flex items-center justify-center gap-1 text-xs font-medium", muted)}>
        <ShoppingBag className="h-3.5 w-3.5" />
        {t("viewItems", { count: products.length })}
      </p>
    </div>
  );
}

function OrderCard({ order, isAgent }: { order: OrderPayload; isAgent: boolean }) {
  const t = useTranslations("Commerce");
  const canEdit = useCan("send-messages");
  const [status, setStatus] = useState<OrderStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const muted = isAgent ? "text-primary-foreground/75" : "text-muted-foreground";

  useEffect(() => {
    if (!order.order_id) return;
    let cancelled = false;
    const supabase = createClient();
    void supabase
      .from("orders")
      .select("status")
      .eq("id", order.order_id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) setStatus(data.status as OrderStatus);
      });
    return () => {
      cancelled = true;
    };
  }, [order.order_id]);

  async function changeStatus(next: OrderStatus) {
    if (!order.order_id || next === status) return;
    const previous = status;
    setStatus(next);
    setSaving(true);
    const supabase = createClient();
    const { error } = await supabase
      .from("orders")
      .update({ status: next, updated_at: new Date().toISOString() })
      .eq("id", order.order_id);
    setSaving(false);
    if (error) {
      setStatus(previous);
      toast.error(t("statusFailed"));
    }
  }

  const count = order.items.reduce((n, i) => n + i.quantity, 0);

  return (
    <div className="w-64 max-w-full">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
          <ShoppingCart className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{t("orderTitle")}</p>
          <p className={cn("text-xs", muted)}>{t("itemCount", { count })}</p>
        </div>
        {order.order_id && status && (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!canEdit || saving}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium disabled:cursor-default",
                STATUS_STYLE[status],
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

      <ul className={cn("mt-2 space-y-1 rounded-lg p-2", isAgent ? "bg-primary-foreground/10" : "bg-muted")}>
        {order.items.map((item, i) => (
          <li key={`${item.product_retailer_id}-${i}`} className="flex items-baseline gap-2 text-xs">
            <span className="shrink-0 font-medium">{item.quantity}×</span>
            <span className="min-w-0 flex-1 truncate">{item.name || item.product_retailer_id}</span>
            {item.currency && (
              <span className={cn("shrink-0", muted)}>
                {formatMoney(item.item_price * item.quantity, item.currency)}
              </span>
            )}
          </li>
        ))}
      </ul>

      {order.currency && (
        <p className="mt-1.5 flex justify-between text-sm font-semibold">
          <span>{t("total")}</span>
          <span>{formatMoney(order.total, order.currency)}</span>
        </p>
      )}
      {order.text && <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{order.text}</p>}
    </div>
  );
}
