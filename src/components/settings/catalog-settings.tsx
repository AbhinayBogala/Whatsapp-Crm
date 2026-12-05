"use client";

import { useEffect, useState } from "react";
import { Loader2, Search, ShoppingBag } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
export function CatalogSettings({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("Commerce.settings");
  const [catalogId, setCatalogId] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [found, setFound] = useState<{ id: string; name?: string }[] | null>(null);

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
      toast.success(data.catalogId ? t("saved") : t("removed"));
    } finally {
      setSaving(false);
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
