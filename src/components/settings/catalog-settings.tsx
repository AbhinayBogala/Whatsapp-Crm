"use client";

import { useEffect, useState } from "react";
import { Loader2, Search, ShoppingBag, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Connect the Meta (Facebook) catalog linked to this WhatsApp number,
 * so agents can send products from the inbox and orders show up in
 * chats (migration 065).
 */
export function CatalogSettings({
  canEdit,
  hideShopSwitches,
  onChange,
}: {
  canEdit: boolean;
  /** The Products page has its own cart / shop icon switches. */
  hideShopSwitches?: boolean;
  /** Called after the catalog is connected, changed or removed. */
  onChange?: (catalogId: string | null) => void;
}) {
  const t = useTranslations("Commerce.settings");
  const [catalogId, setCatalogId] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [found, setFound] = useState<{ id: string; name?: string }[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/whatsapp/catalog", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setSaved(data.catalogId ?? null);
        setCatalogId(data.catalogId ?? "");
      })
      .catch(() => undefined)
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(value: string) {
    setSaving(true);
    try {
      const res = await fetch("/api/whatsapp/catalog", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ catalog_id: value.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || `HTTP ${res.status}`);
        return;
      }
      setSaved(data.catalogId ?? null);
      setCatalogId(data.catalogId ?? "");
      onChange?.(data.catalogId ?? null);
      toast.success(data.catalogId ? t("saved") : t("removed"));
    } finally {
      setSaving(false);
    }
  }

  async function createCatalog() {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/whatsapp/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCreateError(data.error || t("createFailed"));
        return;
      }
      setSaved(data.catalogId);
      onChange?.(data.catalogId ?? null);
      setCatalogId(data.catalogId);
      setFound(null);
      toast.success(data.created ? t("created") : t("linkedExisting"));
      if (data.shopError) toast.warning(t("shopNotOn", { error: data.shopError }), { duration: 10_000 });
    } finally {
      setCreating(false);
    }
  }

  async function detect() {
    setDetecting(true);
    setFound(null);
    try {
      const res = await fetch("/api/whatsapp/catalog?detect=1", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || `HTTP ${res.status}`);
        return;
      }
      if (data.detectError) {
        toast.error(data.detectError);
        return;
      }
      const catalogs = (data.catalogs ?? []) as { id: string; name?: string }[];
      setFound(catalogs);
      if (catalogs.length === 1) setCatalogId(catalogs[0].id);
      if (catalogs.length === 0) toast.error(t("noneFound"));
    } finally {
      setDetecting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <ShoppingBag className="size-4 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : (
          <>
            {!saved && canEdit && (
              <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium">{t("createTitle")}</p>
                  <p className="text-xs text-muted-foreground">{t("createHint")}</p>
                </div>
                <Button onClick={() => void createCatalog()} disabled={creating} className="shrink-0">
                  {creating ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  {t("create")}
                </Button>
              </div>
            )}
            {!saved && canEdit && createError && (
              <div className="space-y-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs">
                <p className="font-medium text-red-600 dark:text-red-400">{createError}</p>
                {/permission/i.test(createError) && (
                  <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
                    <li>{t("fix1")}</li>
                    <li>{t("fix2")}</li>
                    <li>{t("fix3")}</li>
                    <li>{t("fix4")}</li>
                  </ol>
                )}
                <div className="flex flex-wrap gap-3">
                  <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">
                    {t("openSystemUsers")}
                  </a>
                  <a href="https://business.facebook.com/commerce" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">
                    {t("openCommerceManager")}
                  </a>
                </div>
              </div>
            )}
            {!saved && canEdit && <p className="text-xs text-muted-foreground">{t("orExisting")}</p>}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={catalogId}
                onChange={(e) => setCatalogId(e.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                placeholder={t("placeholder")}
                disabled={!canEdit}
                aria-label={t("idLabel")}
              />
              <Button
                variant="outline"
                onClick={() => void detect()}
                disabled={!canEdit || detecting}
                className="shrink-0"
              >
                {detecting ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                {t("detect")}
              </Button>
              <Button
                onClick={() => void save(catalogId)}
                disabled={!canEdit || saving || catalogId === (saved ?? "")}
                className="shrink-0"
              >
                {saving && <Loader2 className="size-4 animate-spin" />}
                {t("save")}
              </Button>
            </div>

            {found && found.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {found.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCatalogId(c.id)}
                    className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                  >
                    {c.name ? `${c.name} · ${c.id}` : c.id}
                  </button>
                ))}
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              {saved ? t("connected", { id: saved }) : t("notConnected")}
            </p>
            <p className="text-xs text-muted-foreground">{t("help")}</p>
            {saved && !hideShopSwitches && <ShopSwitches canEdit={canEdit} />}
            {saved && canEdit && (
              <button
                type="button"
                onClick={() => void save("")}
                className="text-xs text-red-500 hover:underline"
              >
                {t("disconnect")}
              </button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The two shop settings on the WhatsApp number: the shop icon in the
 * chat (catalog visible) and the cart (customers send one order with
 * several products). Read from and saved to Meta directly.
 */
function ShopSwitches({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("Commerce.shop");
  const [state, setState] = useState<{ is_catalog_visible: boolean; is_cart_enabled: boolean } | null>(null);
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
      .catch(() => !cancelled && setError(t("loadFailed")));
    return () => {
      cancelled = true;
    };
  }, [t]);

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
        toast.error(data.error || t("saveFailed"));
        return;
      }
      setState(data);
      toast.success(t("saved"));
    } finally {
      setSaving(null);
    }
  }

  if (error) return <p className="text-xs text-red-500">{t("error", { error })}</p>;
  if (!state) return <Loader2 className="size-4 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-2">
      {(["is_catalog_visible", "is_cart_enabled"] as const).map((key) => (
        <label key={key} className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
          <span>
            <span className="block text-sm">{t(`${key}.label`)}</span>
            <span className="block text-xs text-muted-foreground">{t(`${key}.hint`)}</span>
          </span>
          {saving === key ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : (
            <Switch checked={state[key]} disabled={!canEdit} onCheckedChange={(v) => void change(key, !!v)} />
          )}
        </label>
      ))}
    </div>
  );
}
