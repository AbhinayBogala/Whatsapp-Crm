"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, Loader2, Search, Send, ShoppingBag } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  PRODUCT_LIMITS,
  validateProductPayload,
  type CatalogProduct,
  type ProductMessagePayload,
  type ProductRef,
} from "@/lib/commerce/catalog";

interface ProductPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resolves once the send was handed off (the thread shows it optimistically). */
  onSend: (payload: ProductMessagePayload) => void | Promise<void>;
}

function toRef(p: CatalogProduct): ProductRef {
  return {
    product_retailer_id: p.retailer_id,
    name: p.name,
    price: p.price ?? null,
    image_url: p.image_url ?? null,
    description: p.description?.trim().slice(0, 300) || null,
  };
}

/**
 * Pick products from the WhatsApp catalog and send them: one product
 * goes as a product card, several as a product list the customer can
 * add to their cart.
 */
export function ProductPicker({ open, onOpenChange, onSend }: ProductPickerProps) {
  const t = useTranslations("Commerce");
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; noCatalog: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [header, setHeader] = useState("");
  const [sectionTitle, setSectionTitle] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async (after: string | null) => {
    setLoading(true);
    setError(null);
    try {
      // detailed=1 brings the description, sent with a single product.
      const url = after
        ? `/api/whatsapp/catalog/products?detailed=1&after=${encodeURIComponent(after)}`
        : "/api/whatsapp/catalog/products?detailed=1";
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError({ message: data.error || `HTTP ${res.status}`, noCatalog: data.code === "no_catalog" });
        return;
      }
      setProducts((prev) => {
        const merged = after ? [...prev, ...(data.products ?? [])] : (data.products ?? []);
        const seen = new Set<string>();
        return merged.filter((p: CatalogProduct) => !seen.has(p.retailer_id) && !!seen.add(p.retailer_id));
      });
      setNext(data.next ?? null);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : String(err), noCatalog: false });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    setQuery("");
    setMessage("");
    setHeader(t("defaultHeader"));
    setSectionTitle(t("defaultSection"));
    void load(null);
  }, [open, load, t]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || p.retailer_id.toLowerCase().includes(q),
    );
  }, [products, query]);

  const byId = useMemo(() => new Map(products.map((p) => [p.retailer_id, p])), [products]);

  function toggle(id: string) {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= PRODUCT_LIMITS.maxProducts) {
        toast.error(t("tooMany", { max: PRODUCT_LIMITS.maxProducts }));
        return prev;
      }
      return [...prev, id];
    });
  }

  const multi = selected.length > 1;

  function buildPayload(): ProductMessagePayload | null {
    const refs = selected.map((id) => byId.get(id)).filter(Boolean).map((p) => toRef(p!));
    if (refs.length === 0) return null;
    if (refs.length === 1) {
      return {
        kind: "product",
        catalog_id: "",
        product: refs[0],
        // No message typed: send the product's description, so the
        // customer sees what it is right in the chat.
        body:
          message.trim() ||
          byId.get(selected[0])?.description?.trim().slice(0, PRODUCT_LIMITS.bodyMaxLength) ||
          undefined,
      };
    }
    return {
      kind: "product_list",
      catalog_id: "",
      header: header.trim(),
      body: message.trim() || t("defaultBody"),
      sections: [{ title: sectionTitle.trim() || t("defaultSection"), products: refs }],
    };
  }

  async function handleSend() {
    const payload = buildPayload();
    if (!payload) return;
    const check = validateProductPayload(payload);
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    setSending(true);
    try {
      await onSend(payload);
      onOpenChange(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-primary" />
            {t("pickerTitle")}
          </DialogTitle>
          <DialogDescription>{t("pickerDesc")}</DialogDescription>
        </DialogHeader>

        {error ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-sm">
            <p className="text-muted-foreground">{error.message}</p>
            {error.noCatalog && (
              <Link href="/products" className="mt-2 inline-block text-primary underline">
                {t("openSettings")}
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("search")}
                className="pl-8"
              />
            </div>

            <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
              {visible.map((p) => {
                const isOn = selected.includes(p.retailer_id);
                const unavailable = p.availability && p.availability !== "in stock";
                return (
                  <button
                    key={p.retailer_id}
                    type="button"
                    onClick={() => toggle(p.retailer_id)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg border p-2 text-left transition-colors",
                      isOn ? "border-primary bg-primary/5" : "border-border hover:bg-muted",
                    )}
                  >
                    {p.image_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.image_url} alt="" className="h-10 w-10 shrink-0 rounded object-cover" loading="lazy" />
                    ) : (
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted">
                        <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[p.price, unavailable ? t("outOfStock") : null].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded border",
                        isOn ? "border-primary bg-primary text-primary-foreground" : "border-border",
                      )}
                    >
                      {isOn && <Check className="h-3.5 w-3.5" />}
                    </span>
                  </button>
                );
              })}
              {loading && (
                <div className="flex justify-center py-4">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                </div>
              )}
              {!loading && visible.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">{t("noProducts")}</p>
              )}
              {!loading && next && !query && (
                <Button variant="ghost" size="sm" className="w-full" onClick={() => void load(next)}>
                  {t("loadMore")}
                </Button>
              )}
            </div>

            {selected.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                {multi && (
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      value={header}
                      onChange={(e) => setHeader(e.target.value)}
                      maxLength={PRODUCT_LIMITS.headerMaxLength}
                      placeholder={t("headerPlaceholder")}
                      aria-label={t("headerPlaceholder")}
                    />
                    <Input
                      value={sectionTitle}
                      onChange={(e) => setSectionTitle(e.target.value)}
                      maxLength={PRODUCT_LIMITS.sectionTitleMaxLength}
                      placeholder={t("sectionPlaceholder")}
                      aria-label={t("sectionPlaceholder")}
                    />
                  </div>
                )}
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={PRODUCT_LIMITS.bodyMaxLength}
                  rows={2}
                  placeholder={multi ? t("defaultBody") : t("messagePlaceholder")}
                  className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
                />
              </div>
            )}
          </>
        )}

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {t("selectedCount", { count: selected.length })}
          </span>
          <Button onClick={() => void handleSend()} disabled={selected.length === 0 || sending || !!error}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {multi ? t("sendList") : t("sendProduct")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
