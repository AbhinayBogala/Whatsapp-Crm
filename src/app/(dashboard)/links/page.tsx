"use client";

import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  Copy,
  Download,
  Link2,
  Loader2,
  MessageCircle,
  MousePointerClick,
  Pencil,
  Plus,
  QrCode,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildLinkMessage,
  conversionRate,
  generateLinkCode,
  normalizeLinkPhone,
  shortLinkUrl,
  waMeUrl,
} from "@/lib/wa-links/link";
import type { Tag, WaLink } from "@/types";

interface Draft {
  id: string | null;
  name: string;
  phone: string;
  message: string;
  tag_id: string;
}

const EMPTY_DRAFT: Draft = { id: null, name: "", phone: "", message: "", tag_id: "" };

export default function LinksPage() {
  const t = useTranslations("WaLinks");
  const { accountId, user } = useAuth();
  const canEdit = useCan("send-messages");
  const [links, setLinks] = useState<WaLink[] | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [defaultPhone, setDefaultPhone] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [qrFor, setQrFor] = useState<WaLink | null>(null);
  const [qrData, setQrData] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WaLink | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const load = useCallback(async () => {
    if (!accountId) return;
    const supabase = createClient();
    const [{ data, error }, { data: tagRows }] = await Promise.all([
      supabase
        .from("wa_links")
        .select("*")
        .eq("account_id", accountId)
        .order("created_at", { ascending: false }),
      supabase.from("tags").select("*").order("name"),
    ]);
    if (error) {
      setLoadError(error.message);
      return;
    }
    setLinks((data as WaLink[]) ?? []);
    setTags((tagRows as Tag[]) ?? []);
  }, [accountId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The connected WhatsApp number, to pre-fill new links.
  useEffect(() => {
    fetch("/api/whatsapp/health", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const phone = normalizeLinkPhone(data?.displayPhoneNumber ?? "");
        if (phone) setDefaultPhone(phone);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!qrFor || !origin) return;
    let cancelled = false;
    QRCode.toDataURL(shortLinkUrl(origin, qrFor.code), { width: 640, margin: 2 })
      .then((url) => !cancelled && setQrData(url))
      .catch(() => !cancelled && setQrData(null));
    return () => {
      cancelled = true;
    };
  }, [qrFor, origin]);

  function openNew() {
    setDraft({ ...EMPTY_DRAFT, phone: defaultPhone });
  }

  function openEdit(link: WaLink) {
    setDraft({
      id: link.id,
      name: link.name,
      phone: link.phone,
      message: link.message,
      tag_id: link.tag_id ?? "",
    });
  }

  async function save() {
    if (!draft || !accountId) return;
    const name = draft.name.trim();
    const phone = normalizeLinkPhone(draft.phone);
    if (!name) return toast.error(t("nameRequired"));
    if (!phone) return toast.error(t("phoneInvalid"));
    setSaving(true);
    const supabase = createClient();
    try {
      const fields = {
        name,
        phone,
        message: draft.message.trim(),
        tag_id: draft.tag_id || null,
      };
      if (draft.id) {
        const { error } = await supabase
          .from("wa_links")
          .update({ ...fields, updated_at: new Date().toISOString() })
          .eq("id", draft.id);
        if (error) throw error;
      } else {
        // Codes are random; retry on the rare clash with an existing one.
        let lastError: { message: string; code?: string } | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          const { error } = await supabase.from("wa_links").insert({
            ...fields,
            account_id: accountId,
            created_by: user?.id ?? null,
            code: generateLinkCode(),
          });
          if (!error) {
            lastError = null;
            break;
          }
          lastError = error;
          if (error.code !== "23505") break;
        }
        if (lastError) throw lastError;
      }
      setDraft(null);
      toast.success(t("saved"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (err as { message?: string })?.message ?? String(err));
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    const supabase = createClient();
    const { error } = await supabase.from("wa_links").delete().eq("id", deleting.id);
    if (error) {
      toast.error(error.message);
      return;
    }
    setDeleting(null);
    setLinks((prev) => prev?.filter((l) => l.id !== deleting.id) ?? prev);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  }

  const tagName = (id: string | null) => tags.find((tag) => tag.id === id)?.name;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("description")}</p>
        </div>
        {canEdit && (
          <Button onClick={openNew}>
            <Plus className="h-4 w-4" />
            {t("newLink")}
          </Button>
        )}
      </div>

      {loadError ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
          {t("loadFailed", { error: loadError })}
        </div>
      ) : links === null ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : links.length === 0 ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/40 p-6 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <QrCode className="h-6 w-6 text-primary" />
          </span>
          <p className="text-sm font-medium text-foreground">{t("emptyTitle")}</p>
          <p className="max-w-sm text-xs text-muted-foreground">{t("emptyDesc")}</p>
          {canEdit && (
            <Button size="sm" className="mt-2" onClick={openNew}>
              <Plus className="h-4 w-4" />
              {t("newLink")}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {links.map((link) => {
            const shortUrl = origin ? shortLinkUrl(origin, link.code) : `/w/${link.code}`;
            const rate = conversionRate(link.clicks, link.chats);
            const tag = tagName(link.tag_id);
            return (
              <div key={link.id} className="flex flex-col rounded-xl border border-border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{link.name}</p>
                    <p className="truncate text-xs text-muted-foreground">+{link.phone}</p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(link)}
                        aria-label={t("edit")}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(link)}
                        aria-label={t("delete")}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {link.message && (
                  <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">“{link.message}”</p>
                )}
                {tag && (
                  <span className="mt-2 w-fit rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    {t("tagsAs", { tag })}
                  </span>
                )}

                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <Stat icon={MousePointerClick} value={link.clicks} label={t("clicks")} />
                  <Stat icon={MessageCircle} value={link.chats} label={t("chats")} />
                  <Stat value={rate === null ? "–" : `${rate}%`} label={t("conversion")} />
                </div>

                <div className="mt-3 flex items-center gap-2 rounded-lg bg-muted px-2 py-1.5">
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground">{shortUrl}</span>
                  <button
                    type="button"
                    onClick={() => void copy(shortUrl)}
                    aria-label={t("copy")}
                    className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-3 flex gap-2">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => setQrFor(link)}>
                    <QrCode className="h-4 w-4" />
                    {t("qrCode")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() =>
                      window.open(waMeUrl(link.phone, buildLinkMessage(link.message, link.code)), "_blank", "noopener")
                    }
                  >
                    <MessageCircle className="h-4 w-4" />
                    {t("test")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t("howItWorks")}</p>

      {/* Create / edit */}
      <Dialog open={!!draft} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.id ? t("editTitle") : t("newTitle")}</DialogTitle>
            <DialogDescription>{t("formDesc")}</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="wl-name">{t("name")}</Label>
                <Input
                  id="wl-name"
                  value={draft.name}
                  maxLength={80}
                  placeholder={t("namePlaceholder")}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wl-phone">{t("phone")}</Label>
                <Input
                  id="wl-phone"
                  value={draft.phone}
                  inputMode="tel"
                  placeholder="919876543210"
                  onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                />
                <p className="text-[11px] text-muted-foreground">{t("phoneHint")}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wl-message">{t("message")}</Label>
                <textarea
                  id="wl-message"
                  value={draft.message}
                  maxLength={1000}
                  rows={3}
                  placeholder={t("messagePlaceholder")}
                  onChange={(e) => setDraft({ ...draft, message: e.target.value })}
                  className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wl-tag">{t("tag")}</Label>
                <select
                  id="wl-tag"
                  value={draft.tag_id}
                  onChange={(e) => setDraft({ ...draft, tag_id: e.target.value })}
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                >
                  <option value="">{t("noTag")}</option>
                  {tags.map((tag) => (
                    <option key={tag.id} value={tag.id}>
                      {tag.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* QR code */}
      <Dialog
        open={!!qrFor}
        onOpenChange={(open) => {
          if (!open) {
            setQrFor(null);
            setQrData(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{qrFor?.name}</DialogTitle>
            <DialogDescription>{t("qrDesc")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-center rounded-lg bg-white p-3">
            {qrData ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qrData} alt={t("qrAlt", { name: qrFor?.name ?? "" })} className="h-64 w-64" />
            ) : (
              <div className="flex h-64 w-64 items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              disabled={!qrData}
              onClick={() => {
                if (!qrData || !qrFor) return;
                const a = document.createElement("a");
                a.href = qrData;
                a.download = `devilx-qr-${qrFor.code}.png`;
                a.click();
              }}
            >
              <Download className="h-4 w-4" />
              {t("download")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete */}
      <Dialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{t("deleteDesc", { name: deleting?.name ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {t("cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>
              <Trash2 className="h-4 w-4" />
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({
  icon: Icon,
  value,
  label,
}: {
  icon?: typeof Link2;
  value: number | string;
  label: string;
}) {
  return (
    <div className="rounded-lg border border-border px-2 py-1.5">
      <p className="flex items-center justify-center gap-1 text-base font-semibold text-foreground">
        {Icon && <Icon className="h-3.5 w-3.5 text-muted-foreground" />}
        {value}
      </p>
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
    </div>
  );
}
