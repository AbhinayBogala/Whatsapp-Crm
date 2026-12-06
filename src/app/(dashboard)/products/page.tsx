"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ExternalLink, Eye, ImageIcon, Loader2, Minus, Pencil, Plus, RefreshCw, Search, ShoppingBag, Trash2, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCan } from "@/hooks/use-can";
import { CatalogSettings } from "@/components/settings/catalog-settings";
import type { CatalogProduct } from "@/lib/commerce/catalog";
import { parseMetaPrice } from "@/lib/commerce/product-input";
import { GstRateSelect } from "@/components/settings/gst-rate-select";
import { uploadAccountMediaWithProgress } from "@/lib/storage/upload-media";
import { cn } from "@/lib/utils";

// Solid colours with white text so the badge reads on any product photo.
/** At or below this many units, the stock shows in amber. */
const LOW_STOCK = 5;

const REVIEW_STYLE: Record<string, string> = {
  approved: "bg-green-600 text-white",
  pending: "bg-yellow-400 text-yellow-950",
  unreviewed: "bg-yellow-400 text-yellow-950",
  rejected: "bg-red-600 text-white",
  outdated: "bg-slate-600 text-white",
};

export default function ProductsPage() {
  const t = useTranslations("Products");
  const canEdit = useCan("edit-settings");
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ message: string; noCatalog: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<CatalogProduct | "new" | null>(null);
  const [deleting, setDeleting] = useState<CatalogProduct | null>(null);
  const [viewing, setViewing] = useState<CatalogProduct | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);

  const load = useCallback(async (after?: string | null) => {
    const url = `/api/whatsapp/catalog/products?detailed=1${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const res = await fetch(url, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError({ message: data.error || `HTTP ${res.status}`, noCatalog: data.code === "no_catalog" });
      return;
    }
    setError(null);
    setProducts((prev) => (after ? [...prev, ...data.products] : data.products));
    setNext(data.next ?? null);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void load().finally(() => setLoading(false));
    }, 0);
    return () => window.clearTimeout(id);
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.name.toLowerCase().includes(q) || p.retailer_id.toLowerCase().includes(q));
  }, [products, query]);

  async function refresh() {
    setLoading(true);
    await load();
    setLoading(false);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        <div className="flex gap-2">
          {canEdit && !error?.noCatalog && (
            <Button variant="outline" onClick={() => setCatalogOpen(true)}>
              <BookOpen className="h-4 w-4" />
              {t("catalog")}
            </Button>
          )}
          <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            {t("refresh")}
          </Button>
          {canEdit && !error && (
            <Button onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" />
              {t("add")}
            </Button>
          )}
        </div>
      </div>

      {!error?.noCatalog && <WhatsAppShopBar canEdit={canEdit} />}

      {error?.noCatalog && canEdit ? (
        // No catalog yet: connect or create it right here.
        <CatalogSettings canEdit={canEdit} hideShopSwitches onChange={(id) => id && void refresh()} />
      ) : error ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm">
          <p className="font-medium">{error.noCatalog ? t("noCatalogTitle") : t("errorTitle")}</p>
          <p className="mt-1 text-muted-foreground">{error.noCatalog ? t("noCatalogBody") : error.message}</p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{t("reviewNote")}</p>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} className="h-8 w-56 pl-8" />
            </div>
          </div>

          {loading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-64 animate-pulse rounded-xl border border-border bg-card" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-14 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                <ShoppingBag className="h-6 w-6" />
              </span>
              <p className="mt-4 font-semibold">{products.length === 0 ? t("emptyTitle") : t("noMatches")}</p>
              {products.length === 0 && <p className="mt-1 max-w-md text-sm text-muted-foreground">{t("emptyBody")}</p>}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filtered.map((p) => (
                <div key={p.id ?? p.retailer_id} className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
                  <button
                    type="button"
                    onClick={() => setViewing(p)}
                    className="relative block aspect-square bg-muted text-left"
                    aria-label={t("viewProduct", { name: p.name })}
                  >
                    {p.image_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.image_url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full items-center justify-center text-muted-foreground">
                        <ImageIcon className="h-8 w-8" />
                      </span>
                    )}
                    {p.review_status && (
                      <span
                        className={cn(
                          "absolute left-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-semibold shadow-sm",
                          REVIEW_STYLE[p.review_status] ?? "bg-slate-600 text-white",
                        )}
                      >
                        {t.has(`review.${p.review_status}`) ? t(`review.${p.review_status}`) : p.review_status}
                      </span>
                    )}
                  </button>
                  <div className="flex flex-1 flex-col p-3">
                    <p className="line-clamp-2 text-sm font-medium">{p.name}</p>
                    <PriceTag product={p} className="mt-0.5 text-sm" />
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      <span
                        className={cn(
                          "font-medium",
                          p.availability === "out of stock" || p.inventory === 0
                            ? "text-red-500"
                            : p.inventory != null && p.inventory <= LOW_STOCK
                              ? "text-amber-500"
                              : "text-foreground",
                        )}
                      >
                        {p.availability === "out of stock" || p.inventory === 0
                          ? t("outOfStock")
                          : p.inventory != null
                            ? t("stockLeft", { count: p.inventory })
                            : t("inStock")}
                      </span>{" "}
                      · {p.retailer_id}
                    </p>
                    {p.stock_set != null && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {t("stockCounts", { set: p.stock_set, sold: p.sold ?? 0, left: p.inventory ?? 0 })}
                      </p>
                    )}
                    {p.gst_rate != null && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{t("gstRate", { rate: p.gst_rate })}</p>
                    )}
                    <div className="mt-auto flex flex-wrap gap-1 pt-2">
                      <Button size="xs" variant="outline" onClick={() => setViewing(p)}>
                        <Eye className="h-3 w-3" />
                        {t("view")}
                      </Button>
                      {canEdit && p.id && (
                        <>
                          <Button size="xs" variant="outline" onClick={() => setEditing(p)}>
                            <Pencil className="h-3 w-3" />
                            {t("edit")}
                          </Button>
                          <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-red-500" onClick={() => setDeleting(p)}>
                            <Trash2 className="h-3 w-3" />
                            {t("delete")}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {next && !query && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                disabled={loadingMore}
                onClick={() => {
                  setLoadingMore(true);
                  void load(next).finally(() => setLoadingMore(false));
                }}
              >
                {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                {t("loadMore")}
              </Button>
            </div>
          )}
        </>
      )}

      {editing && (
        <ProductDialog
          product={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      <Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("catalogTitle")}</DialogTitle>
            <DialogDescription>{t("catalogHint")}</DialogDescription>
          </DialogHeader>
          <CatalogSettings
            canEdit={canEdit}
            hideShopSwitches
            onChange={() => {
              setCatalogOpen(false);
              void refresh();
            }}
          />
        </DialogContent>
      </Dialog>
      <DeleteDialog product={deleting} onClose={() => setDeleting(null)} onDeleted={() => void refresh()} />
      <ProductView
        product={viewing}
        onClose={() => setViewing(null)}
        onEdit={
          canEdit
            ? (p) => {
                setViewing(null);
                setEditing(p);
              }
            : undefined
        }
      />
    </div>
  );
}

/** Everything about one product, read-only. */
function ProductView({
  product,
  onClose,
  onEdit,
}: {
  product: CatalogProduct | null;
  onClose: () => void;
  onEdit?: (p: CatalogProduct) => void;
}) {
  const t = useTranslations("Products");
  const p = product;
  const out = p?.availability === "out of stock" || p?.inventory === 0;
  const review = p?.review_status ?? null;

  return (
    <Dialog open={!!p} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {p && (
          <>
            <DialogHeader>
              <DialogTitle className="pr-6">{p.name}</DialogTitle>
              <DialogDescription>{t("viewer.subtitle")}</DialogDescription>
            </DialogHeader>

            <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
              <div className="aspect-square overflow-hidden rounded-xl border border-border bg-muted">
                {p.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full items-center justify-center text-muted-foreground">
                    <ImageIcon className="h-10 w-10" />
                  </span>
                )}
              </div>

              <div className="min-w-0 space-y-4">
                <div>
                  <PriceTag product={p} className="text-2xl font-semibold" />
                  {p.sale_price && (
                    <p className="text-xs text-muted-foreground">
                      {p.sale_ends ? t("viewer.saleUntil", { date: new Date(p.sale_ends).toLocaleDateString() }) : t("viewer.saleOn")}
                    </p>
                  )}
                  <p className={cn("mt-1 text-sm font-medium", out ? "text-red-500" : p.inventory != null && p.inventory <= LOW_STOCK ? "text-amber-500" : "text-green-600")}>
                    {out
                      ? t("outOfStock")
                      : p.inventory != null
                        ? t("stockLeft", { count: p.inventory })
                        : t("viewer.noLimit")}
                  </p>
                </div>

                {review && (
                  <div className="rounded-lg border border-border p-3">
                    <span
                      className={cn(
                        "inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold",
                        REVIEW_STYLE[review] ?? "bg-slate-600 text-white",
                      )}
                    >
                      {t.has(`review.${review}`) ? t(`review.${review}`) : review}
                    </span>
                    {t.has(`viewer.reviewHint.${review}`) && (
                      <p className="mt-1.5 text-xs text-muted-foreground">{t(`viewer.reviewHint.${review}`)}</p>
                    )}
                  </div>
                )}

                <div>
                  <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("viewer.description")}</h3>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                    {p.description?.trim() || <span className="text-muted-foreground">{t("viewer.noDescription")}</span>}
                  </p>
                </div>

                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                  {p.stock_set != null && (
                    <>
                      <ViewRow label={t("viewer.stockSet")} value={String(p.stock_set)} />
                      <ViewRow label={t("viewer.sold")} value={String(p.sold ?? 0)} />
                      <ViewRow label={t("viewer.left")} value={String(p.inventory ?? 0)} />
                    </>
                  )}
                  <ViewRow label={t("viewer.code")} value={p.retailer_id} mono />
                  <ViewRow label={t("viewer.gst")} value={p.gst_rate != null ? `${p.gst_rate}%` : t("viewer.gstDefault")} />
                  {p.brand && <ViewRow label={t("viewer.brand")} value={p.brand} />}
                  {p.currency && <ViewRow label={t("viewer.currency")} value={p.currency} />}
                  <ViewRow label={t("viewer.availability")} value={out ? t("outOfStock") : t("inStock")} />
                  {p.id && <ViewRow label={t("viewer.metaId")} value={p.id} mono />}
                  {p.url && (
                    <>
                      <dt className="text-muted-foreground">{t("viewer.link")}</dt>
                      <dd className="min-w-0">
                        <a
                          href={p.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-full items-center gap-1 text-primary hover:underline"
                        >
                          <span className="truncate">{p.url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                {t("viewer.close")}
              </Button>
              {onEdit && p.id && (
                <Button onClick={() => onEdit(p)}>
                  <Pencil className="h-4 w-4" />
                  {t("edit")}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ViewRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 break-all", mono && "font-mono text-xs leading-5")}>{value}</dd>
    </>
  );
}

function ProductDialog({ product, onClose, onSaved }: { product: CatalogProduct | null; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("Products.form");
  const fileInput = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(() => ({
    name: product?.name ?? "",
    description: product?.description ?? "",
    price: product ? String(parseMetaPrice(product.price) ?? "") : "",
    currency: product?.currency ?? "INR",
    image_url: product?.image_url ?? "",
    url: product?.url ?? "",
    brand: product?.brand ?? "",
    inventory: product?.inventory != null ? String(product.inventory) : "",
    availability: product?.availability === "out of stock" ? "out of stock" : "in stock",
    retailer_id: product?.retailer_id ?? "",
    gst_rate: product?.gst_rate != null ? String(product.gst_rate) : "default",
    sale_price: product?.sale_price ? String(parseMetaPrice(product.sale_price) ?? "") : "",
    sale_ends: product?.sale_ends ? toDateInput(product.sale_ends) : "",
  }));
  // A sale is only sent when it changed, so other edits leave it running.
  const saleChanged =
    form.sale_price !== (product?.sale_price ? String(parseMetaPrice(product.sale_price) ?? "") : "") ||
    form.sale_ends !== (product?.sale_ends ? toDateInput(product.sale_ends) : "");
  const [uploading, setUploading] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (!["image/jpeg", "image/png"].includes(file.type)) {
      toast.error(t("imageType"));
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error(t("imageSize"));
      return;
    }
    setUploading(0);
    try {
      const { publicUrl } = await uploadAccountMediaWithProgress("chat-media", file, (p) => setUploading(p));
      set("image_url", publicUrl);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      setUploading(null);
    }
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(product?.id ? `/api/whatsapp/catalog/products/${product.id}` : "/api/whatsapp/catalog/products", {
        method: product?.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          price: Number(form.price),
          // Only a new stock number restarts the "sold" count.
          stock_changed: !product || form.inventory !== (product.inventory != null ? String(product.inventory) : ""),
          gst_rate: form.gst_rate === "default" ? null : form.gst_rate,
          sale_price: saleChanged ? (form.sale_price.trim() === "" ? (product?.sale_price ? "" : undefined) : form.sale_price) : undefined,
          // The sale runs to the end of that day.
          sale_ends: form.sale_ends ? new Date(`${form.sale_ends}T23:59:59`).toISOString() : "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("failed"), { duration: 10_000 });
        return;
      }
      toast.success(product ? t("updated") : t("created"));
      if (data.warning) toast.warning(data.warning, { duration: 10_000 });
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{product ? t("editTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-border bg-muted text-muted-foreground hover:bg-muted/70"
            >
              {form.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={form.image_url} alt="" className="h-full w-full object-cover" />
              ) : uploading !== null ? (
                <span className="text-xs">{uploading}%</span>
              ) : (
                <Upload className="h-5 w-5" />
              )}
            </button>
            <input ref={fileInput} type="file" accept="image/jpeg,image/png" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
            <div className="flex-1 space-y-1.5">
              <p className="text-xs text-muted-foreground">{t("imageHint")}</p>
              <Input value={form.image_url} onChange={(e) => set("image_url", e.target.value)} placeholder="https://…" className="h-8" />
            </div>
          </div>
          <Field label={t("name")}>
            <Input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={150} />
          </Field>
          <Field label={t("descriptionLabel")}>
            <Textarea value={form.description} onChange={(e) => set("description", e.target.value)} rows={3} maxLength={5000} />
          </Field>
          <div className="grid grid-cols-[minmax(0,1fr)_90px] gap-3">
            <Field label={t("price")}>
              <Input value={form.price} onChange={(e) => set("price", e.target.value)} inputMode="decimal" placeholder="499" />
            </Field>
            <Field label={t("currency")}>
              <Input value={form.currency} onChange={(e) => set("currency", e.target.value.toUpperCase().slice(0, 3))} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("salePrice")} hint={t("salePriceHint")}>
              <Input value={form.sale_price} onChange={(e) => set("sale_price", e.target.value)} inputMode="decimal" placeholder={t("optional")} />
            </Field>
            <Field label={t("saleEnds")}>
              <Input type="date" value={form.sale_ends} disabled={!form.sale_price.trim()} onChange={(e) => set("sale_ends", e.target.value)} />
            </Field>
          </div>
          <Field label={t("link")} hint={t("linkHint")}>
            <Input value={form.url} onChange={(e) => set("url", e.target.value)} placeholder="https://yourshop.com/product" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("availability")}>
              <select
                value={form.availability}
                onChange={(e) => set("availability", e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
              >
                <option value="in stock">{t("inStock")}</option>
                <option value="out of stock">{t("outOfStock")}</option>
              </select>
            </Field>
            <Field label={t("brand")}>
              <Input value={form.brand} onChange={(e) => set("brand", e.target.value)} maxLength={100} />
            </Field>
          </div>
          <Field label={t("stock")} hint={t("stockHint")}>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("stockLess")}
                onClick={() => set("inventory", String(Math.max(0, (Number(form.inventory) || 0) - 1)))}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
                value={form.inventory}
                onChange={(e) => set("inventory", e.target.value.replace(/\D/g, "").slice(0, 7))}
                inputMode="numeric"
                placeholder={t("stockPlaceholder")}
                className="w-32 text-center"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("stockMore")}
                onClick={() => set("inventory", String((Number(form.inventory) || 0) + 1))}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </Field>
          <Field label={t("gst")} hint={t("gstHint")}>
            <GstRateSelect value={form.gst_rate} onChange={(v) => set("gst_rate", v)} defaultLabel={t("gstDefault")} />
          </Field>
          <Field label={t("code")} hint={product ? t("codeLocked") : t("codeHint")}>
            <Input value={form.retailer_id} onChange={(e) => set("retailer_id", e.target.value)} disabled={!!product} maxLength={100} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={saving || uploading !== null}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {product ? t("save") : t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ product, onClose, onDeleted }: { product: CatalogProduct | null; onClose: () => void; onDeleted: () => void }) {
  const t = useTranslations("Products");
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!product?.id) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/whatsapp/catalog/products/${product.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t("deleteFailed"));
        return;
      }
      toast.success(t("deleted"));
      onClose();
      onDeleted();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("deleteTitle")}</DialogTitle>
          <DialogDescription>{t("deleteBody", { name: product?.name ?? "" })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("form.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

/**
 * The WhatsApp shop switches (cart, shop icon), at hand on the Products
 * page.
 */
function WhatsAppShopBar({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("Products.shopBar");
  const ts = useTranslations("Commerce.shop");
  const [state, setState] = useState<{ is_catalog_visible: boolean; is_cart_enabled: boolean; saved?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/whatsapp/commerce-settings", { cache: "no-store" })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (!r.ok) setError(data.error || `HTTP ${r.status}`);
        else setState(data);
      })
      .catch(() => !cancelled && setError(ts("loadFailed")));
    return () => {
      cancelled = true;
    };
  }, [ts]);

  async function change(key: "is_catalog_visible" | "is_cart_enabled", value: boolean) {
    setSaving(key);
    try {
      const res = await fetch("/api/whatsapp/commerce-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = String(data.error || ts("saveFailed"));
        toast.error(/permission|2388137/i.test(msg) ? t("needsAccess") : msg, { duration: 12_000 });
        return;
      }
      setState(data);
      toast.success(
        key === "is_cart_enabled" ? (value ? t("cartOn") : t("cartOff")) : value ? t("iconOn") : t("iconOff"),
      );
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-border bg-card px-4 py-3">
      <span className="text-sm font-medium">{t("title")}</span>
      {error ? (
        <span className="text-xs text-muted-foreground">
          {/permission|2388137/i.test(error) ? t("needsAccess") : ts("error", { error })}
        </span>
      ) : !state ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      ) : (
        (["is_cart_enabled", "is_catalog_visible"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 text-sm" title={ts(`${key}.hint`)}>
            {saving === key ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : (
              <Switch checked={state[key]} disabled={!canEdit} onCheckedChange={(v) => void change(key, !!v)} />
            )}
            <span>{key === "is_cart_enabled" ? t("cart") : t("icon")}</span>
            <span className={cn("text-xs font-medium", state[key] ? "text-green-600" : "text-muted-foreground")}>
              {state[key] ? t("on") : t("off")}
            </span>
          </label>
        ))
      )}
      {state && state.saved === false && <span className="text-xs text-muted-foreground">{t("defaultNote")}</span>}
    </div>
  );
}

/** The price, or the sale price with the regular one struck through. */
function PriceTag({ product, className }: { product: CatalogProduct; className?: string }) {
  if (!product.sale_price) return <p className={cn("tabular-nums", className)}>{product.price ?? "—"}</p>;
  return (
    <p className={cn("flex flex-wrap items-baseline gap-1.5 tabular-nums", className)}>
      <span className="text-emerald-600 dark:text-emerald-400">{product.sale_price}</span>
      <span className="text-[0.75em] font-normal text-muted-foreground line-through">{product.price}</span>
    </p>
  );
}

/** A date for <input type="date">, in local time. */
function toDateInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
