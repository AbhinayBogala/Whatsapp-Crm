"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  GripVertical,
  ImageIcon,
  Loader2,
  Plus,
  Send,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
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
import { WhatsAppCarouselPreview } from "@/components/campaigns/carousel-preview";
import { useCan } from "@/hooks/use-can";
import { createClient } from "@/lib/supabase/client";
import {
  CAROUSEL_LIMITS,
  CAROUSEL_MEDIA,
  composeCardBody,
  validateCarouselTemplate,
  type CarouselCardInput,
  type CarouselIssue,
  type CarouselMediaType,
} from "@/lib/whatsapp/carousel";
import { extractVariableIndices } from "@/lib/whatsapp/template-validators";
import { uploadAccountMediaWithProgress } from "@/lib/storage/upload-media";
import { cn } from "@/lib/utils";
import type { CarouselButton, CarouselCard, MessageTemplate } from "@/types";

type ButtonType = CarouselButton["type"];

interface ButtonValue {
  text: string;
  url: string;
  phone: string;
}

interface CardDraft {
  key: string;
  media_url: string;
  uploading: boolean;
  progress: number;
  title: string;
  description: string;
  buttons: ButtonValue[];
}

const LANGUAGES = [
  { code: "en_US", label: "English (US)" },
  { code: "en_GB", label: "English (UK)" },
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi" },
  { code: "te", label: "Telugu" },
  { code: "ta", label: "Tamil" },
  { code: "kn", label: "Kannada" },
  { code: "ml", label: "Malayalam" },
  { code: "mr", label: "Marathi" },
  { code: "bn", label: "Bengali" },
  { code: "gu", label: "Gujarati" },
  { code: "es", label: "Spanish" },
  { code: "pt_BR", label: "Portuguese (BR)" },
  { code: "ko", label: "Korean" },
  { code: "ar", label: "Arabic" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
] as const;

let keySeq = 0;
const newKey = () => `card-${Date.now()}-${keySeq++}`;

function emptyButton(): ButtonValue {
  return { text: "", url: "", phone: "" };
}

function emptyCard(buttonCount: number): CardDraft {
  return {
    key: newKey(),
    media_url: "",
    uploading: false,
    progress: 0,
    title: "",
    description: "",
    buttons: Array.from({ length: buttonCount }, emptyButton),
  };
}

function fromButton(b: CarouselButton | undefined): ButtonValue {
  if (!b) return emptyButton();
  return {
    text: b.text ?? "",
    url: b.type === "URL" ? b.url ?? "" : "",
    phone: b.type === "PHONE_NUMBER" ? b.phone_number ?? "" : "",
  };
}

function fromStoredCard(c: CarouselCard, buttonCount: number): CardDraft {
  const split = c.title !== undefined || c.description !== undefined;
  return {
    key: newKey(),
    media_url: c.media_url ?? "",
    uploading: false,
    progress: c.media_url ? 100 : 0,
    title: split ? c.title ?? "" : "",
    description: split ? c.description ?? "" : c.body_text ?? "",
    buttons: Array.from({ length: buttonCount }, (_, j) => fromButton(c.buttons?.[j])),
  };
}

function toButton(type: ButtonType, v: ButtonValue): CarouselButton {
  if (type === "URL") return { type, text: v.text, url: v.url };
  if (type === "PHONE_NUMBER") return { type, text: v.text, phone_number: v.phone };
  return { type, text: v.text };
}

export default function NewCarouselTemplatePage() {
  const t = useTranslations("Campaigns.builder");
  const router = useRouter();
  const canEdit = useCan("edit-settings");

  const [name, setName] = useState("");
  const [language, setLanguage] = useState("en_US");
  const [body, setBody] = useState("");
  const [samples, setSamples] = useState<string[]>([]);
  const [mediaType, setMediaType] = useState<CarouselMediaType>("image");
  const [buttonTypes, setButtonTypes] = useState<ButtonType[]>(["URL"]);
  const [cards, setCards] = useState<CardDraft[]>(() => [emptyCard(1), emptyCard(1)]);
  const [active, setActive] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Editing an existing template (/templates/carousel/new?edit=<id>).
  const [editId, setEditId] = useState<string | null>(null);
  const [loadingEdit, setLoadingEdit] = useState(false);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("edit");
    if (!id) return;
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoadingEdit(true);
      const { data, error } = await createClient()
        .from("message_templates")
        .select("*")
        .eq("id", id)
        .maybeSingle<MessageTemplate>();
      if (cancelled) return;
      const stored = data?.carousel_cards;
      if (error || !data || !stored?.length) {
        toast.error(t("loadFailed"));
        setLoadingEdit(false);
        return;
      }
      const types = (stored[0].buttons ?? []).map((b) => b.type);
      const buttonTypesFromCards: ButtonType[] = types.length ? types : ["URL"];
      setEditId(data.id);
      setName(data.name);
      setLanguage(data.language ?? "en_US");
      setBody(data.body_text ?? "");
      setSamples(data.sample_values?.body ?? []);
      setMediaType(stored[0].media_type === "video" ? "video" : "image");
      setButtonTypes(buttonTypesFromCards);
      setCards(stored.map((c) => fromStoredCard(c, buttonTypesFromCards.length)));
      setActive(0);
      setLoadingEdit(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [t]);

  const varCount = useMemo(() => {
    const vars = extractVariableIndices(body);
    return vars.length ? Math.max(...vars) : 0;
  }, [body]);

  const input = useMemo(
    () => ({
      name,
      language,
      body_text: body,
      body_samples: samples.slice(0, varCount),
      cards: cards.map(
        (c): CarouselCardInput => ({
          media_type: mediaType,
          media_url: c.media_url,
          title: c.title,
          description: c.description,
          buttons: buttonTypes.map((type, j) => toButton(type, c.buttons[j] ?? emptyButton())),
        }),
      ),
    }),
    [name, language, body, samples, varCount, cards, mediaType, buttonTypes],
  );
  const issues = useMemo(() => validateCarouselTemplate(input), [input]);
  const uploading = cards.some((c) => c.uploading);

  const issueFor = (card: number | null, field: string): CarouselIssue | undefined =>
    showErrors ? issues.find((i) => i.card === card && i.field === field) : undefined;
  const cardHasIssue = (i: number) => showErrors && issues.some((x) => x.card === i);

  const previewBody = useMemo(
    () => body.replace(/\{\{(\d+)\}\}/g, (m, n) => samples[Number(n) - 1]?.trim() || m),
    [body, samples],
  );
  const previewCards = input.cards.map((c) => ({ ...c, media_type: mediaType }));

  // ── Card operations ──────────────────────────────────────────────
  function updateCard(i: number, patch: Partial<CardDraft>) {
    setCards((prev) => prev.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  }
  function updateButton(i: number, b: number, patch: Partial<ButtonValue>) {
    setCards((prev) =>
      prev.map((c, j) =>
        j === i ? { ...c, buttons: c.buttons.map((v, k) => (k === b ? { ...v, ...patch } : v)) } : c,
      ),
    );
  }
  function addCard() {
    if (cards.length >= CAROUSEL_LIMITS.maxCards) return;
    setCards((prev) => [...prev, emptyCard(buttonTypes.length)]);
    setActive(cards.length);
  }
  function duplicateCard(i: number) {
    if (cards.length >= CAROUSEL_LIMITS.maxCards) return;
    setCards((prev) => {
      const copy = { ...prev[i], key: newKey(), uploading: false, buttons: prev[i].buttons.map((b) => ({ ...b })) };
      return [...prev.slice(0, i + 1), copy, ...prev.slice(i + 1)];
    });
    setActive(i + 1);
  }
  function deleteCard(i: number) {
    if (cards.length <= 1) return;
    setCards((prev) => prev.filter((_, j) => j !== i));
    setActive((a) => Math.max(0, Math.min(a > i ? a - 1 : a, cards.length - 2)));
  }
  function moveCard(from: number, to: number) {
    if (to < 0 || to >= cards.length || from === to) return;
    setCards((prev) => {
      const next = prev.slice();
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setActive(to);
  }

  // ── Buttons (same set on every card, as Meta requires) ───────────
  function setButtonType(b: number, type: ButtonType) {
    setButtonTypes((prev) => prev.map((x, k) => (k === b ? type : x)));
  }
  function addButtonSlot() {
    if (buttonTypes.length >= CAROUSEL_LIMITS.maxButtons) return;
    setButtonTypes((prev) => [...prev, "QUICK_REPLY"]);
    setCards((prev) => prev.map((c) => ({ ...c, buttons: [...c.buttons, emptyButton()] })));
  }
  function removeButtonSlot(b: number) {
    if (buttonTypes.length <= CAROUSEL_LIMITS.minButtons) return;
    setButtonTypes((prev) => prev.filter((_, k) => k !== b));
    setCards((prev) => prev.map((c) => ({ ...c, buttons: c.buttons.filter((_, k) => k !== b) })));
  }

  // ── Media ────────────────────────────────────────────────────────
  function changeMediaType(type: CarouselMediaType) {
    if (type === mediaType) return;
    setMediaType(type);
    // Media of the other kind no longer fits; clear it.
    setCards((prev) => prev.map((c) => ({ ...c, media_url: "", progress: 0 })));
  }
  async function onFile(file: File | undefined) {
    if (!file) return;
    const i = active;
    const spec = CAROUSEL_MEDIA[mediaType];
    if (!(spec.mimeTypes as readonly string[]).includes(file.type)) {
      toast.error(t("wrongFormat", { formats: spec.label }));
      return;
    }
    if (file.size > spec.maxBytes) {
      toast.error(t("tooBig", { formats: spec.label }));
      return;
    }
    const key = cards[i]?.key;
    const patchByKey = (patch: Partial<CardDraft>) =>
      setCards((prev) => prev.map((c) => (c.key === key ? { ...c, ...patch } : c)));
    patchByKey({ uploading: true, progress: 0 });
    try {
      const { publicUrl } = await uploadAccountMediaWithProgress("chat-media", file, (p) =>
        patchByKey({ progress: p }),
      );
      patchByKey({ media_url: publicUrl, uploading: false, progress: 100 });
    } catch (err) {
      patchByKey({ uploading: false, progress: 0 });
      toast.error(err instanceof Error ? err.message : t("uploadFailed"));
    }
  }

  // ── Submit ───────────────────────────────────────────────────────
  function review() {
    setShowErrors(true);
    if (uploading) {
      toast.error(t("waitUpload"));
      return;
    }
    if (issues.length > 0) {
      const first = issues[0];
      if (first.card !== null) setActive(first.card);
      toast.error(first.card !== null ? t("fixCard", { n: first.card + 1, message: first.message }) : first.message);
      return;
    }
    setConfirmOpen(true);
  }

  async function submit() {
    setSubmitting(true);
    try {
      const res = await fetch(editId ? `/api/whatsapp/templates/carousel/${editId}` : "/api/whatsapp/templates/carousel", {
        method: editId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("submitFailed"));
      toast.success(data.dry_run ? t("submittedDryRun") : t("submitted"));
      router.push("/templates");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("submitFailed"));
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  }

  if (!canEdit) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
        {t("adminOnly")}
      </div>
    );
  }

  if (loadingEdit) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  const card = cards[active] ?? cards[0];
  const cardText = composeCardBody(card?.title, card?.description);

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_360px] [&>*]:min-w-0">
      <div className="min-w-0 space-y-5">
        <button
          type="button"
          onClick={() => router.push("/templates")}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("back")}
        </button>

        {editId && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-foreground">
            {t("editingNote", { name })}
          </div>
        )}

        {/* 1. Details */}
        <Section step={1} title={t("detailsTitle")} hint={t("detailsHint")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("name")} hint={t("nameHint")} error={issueFor(null, "name")?.message}>
              <Input
                value={name}
                disabled={!!editId}
                onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, ""))}
                placeholder="summer_phones_carousel"
                maxLength={512}
              />
            </Field>
            <Field label={t("language")}>
              <select
                value={language}
                disabled={!!editId}
                onChange={(e) => setLanguage(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.code})
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">{t("categoryNote")}</p>
        </Section>

        {/* 2. Message */}
        <Section step={2} title={t("messageTitle")} hint={t("messageHint")}>
          <Field
            label={t("body")}
            error={issueFor(null, "body")?.message}
            counter={`${body.length}/${CAROUSEL_LIMITS.bodyMaxLength}`}
          >
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={CAROUSEL_LIMITS.bodyMaxLength}
              rows={4}
              placeholder={t("bodyPlaceholder")}
              className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus:border-primary/50"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setBody((b) => `${b}${b && !b.endsWith(" ") ? " " : ""}{{${varCount + 1}}}`)}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addVariable")}
            </Button>
            <span className="text-xs text-muted-foreground">{t("variableHint")}</span>
          </div>
          {varCount > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {Array.from({ length: varCount }, (_, i) => (
                <Field
                  key={i}
                  label={t("sampleFor", { variable: `{{${i + 1}}}` })}
                  error={issueFor(null, `sample_${i + 1}`)?.message}
                >
                  <Input
                    value={samples[i] ?? ""}
                    onChange={(e) =>
                      setSamples((prev) => {
                        const next = prev.slice();
                        next[i] = e.target.value;
                        return next;
                      })
                    }
                    placeholder={i === 0 ? "Priya" : t("samplePlaceholder")}
                  />
                </Field>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t("noHeaderFooter")}</p>
        </Section>

        {/* 3. Cards */}
        <Section
          step={3}
          title={t("cardsTitle")}
          hint={t("cardsHint", { min: CAROUSEL_LIMITS.minCards, max: CAROUSEL_LIMITS.maxCards })}
          aside={
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
                cards.length < CAROUSEL_LIMITS.minCards ? "bg-red-500/10 text-red-500" : "bg-muted text-muted-foreground",
              )}
            >
              {t("cardCounter", { count: cards.length, max: CAROUSEL_LIMITS.maxCards })}
            </span>
          }
        >
          {/* Shared settings: media type + buttons */}
          <div className="grid gap-4 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
            <div>
              <p className="mb-1.5 text-xs font-medium text-foreground">{t("mediaType")}</p>
              <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                {(["image", "video"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => changeMediaType(type)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium",
                      mediaType === type ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {type === "image" ? <ImageIcon className="h-3.5 w-3.5" /> : <Video className="h-3.5 w-3.5" />}
                    {t(type === "image" ? "image" : "video")}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                {CAROUSEL_MEDIA[mediaType].label} · {t("sameOnAllCards")}
              </p>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-foreground">{t("buttons")}</p>
              <div className="space-y-1.5">
                {buttonTypes.map((type, b) => (
                  <div key={b} className="flex items-center gap-1.5">
                    <select
                      value={type}
                      onChange={(e) => setButtonType(b, e.target.value as ButtonType)}
                      className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                      aria-label={t("buttonType", { n: b + 1 })}
                    >
                      <option value="URL">{t("btnUrl")}</option>
                      <option value="QUICK_REPLY">{t("btnQuickReply")}</option>
                      <option value="PHONE_NUMBER">{t("btnPhone")}</option>
                    </select>
                    {buttonTypes.length > CAROUSEL_LIMITS.minButtons && (
                      <button
                        type="button"
                        onClick={() => removeButtonSlot(b)}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label={t("removeButton")}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                {buttonTypes.length < CAROUSEL_LIMITS.maxButtons && (
                  <button
                    type="button"
                    onClick={addButtonSlot}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <Plus className="h-3 w-3" />
                    {t("addButton")}
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">{t("buttonsHint")}</p>
            </div>
          </div>

          {/* Card tabs: click to edit, drag to reorder */}
          <div className="flex flex-wrap items-center gap-1.5">
            {cards.map((c, i) => (
              <div
                key={c.key}
                draggable
                onDragStart={(e) => {
                  setDragFrom(i);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFrom !== null) moveCard(dragFrom, i);
                  setDragFrom(null);
                }}
                onDragEnd={() => setDragFrom(null)}
                onClick={() => setActive(i)}
                className={cn(
                  "group flex cursor-pointer select-none items-center gap-1.5 rounded-lg border py-1 pl-1 pr-2.5 text-xs font-medium transition-colors",
                  i === active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                  cardHasIssue(i) && "border-red-500/60",
                  dragFrom === i && "opacity-50",
                )}
                title={t("dragHint")}
              >
                <GripVertical className="h-3.5 w-3.5 cursor-grab text-muted-foreground" />
                <span className="flex h-6 w-6 items-center justify-center overflow-hidden rounded bg-muted">
                  {c.media_url && mediaType === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.media_url} alt="" className="h-full w-full object-cover" />
                  ) : c.uploading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <span className="tabular-nums">{i + 1}</span>
                  )}
                </span>
                {t("cardN", { n: i + 1 })}
                {cardHasIssue(i) && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addCard}
              disabled={cards.length >= CAROUSEL_LIMITS.maxCards}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addCard")}
            </Button>
          </div>
          {issueFor(null, "cards") && <p className="text-xs text-red-500">{issueFor(null, "cards")!.message}</p>}

          {/* Active card editor */}
          {card && (
            <div className="space-y-4 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-foreground">{t("editingCard", { n: active + 1 })}</p>
                <div className="flex items-center gap-1">
                  <IconBtn label={t("moveLeft")} onClick={() => moveCard(active, active - 1)} disabled={active === 0}>
                    <ChevronLeft className="h-4 w-4" />
                  </IconBtn>
                  <IconBtn
                    label={t("moveRight")}
                    onClick={() => moveCard(active, active + 1)}
                    disabled={active === cards.length - 1}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </IconBtn>
                  <IconBtn
                    label={t("duplicate")}
                    onClick={() => duplicateCard(active)}
                    disabled={cards.length >= CAROUSEL_LIMITS.maxCards}
                  >
                    <Copy className="h-4 w-4" />
                  </IconBtn>
                  <IconBtn label={t("deleteCard")} onClick={() => deleteCard(active)} disabled={cards.length <= 1} danger>
                    <Trash2 className="h-4 w-4" />
                  </IconBtn>
                </div>
              </div>

              {/* Media */}
              <Field label={t(mediaType === "image" ? "cardImage" : "cardVideo")} error={issueFor(active, "media")?.message}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="relative flex aspect-[1.91/1] w-full max-w-[220px] items-center justify-center overflow-hidden rounded-md border border-dashed border-border bg-muted/40">
                    {card.media_url ? (
                      mediaType === "image" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={card.media_url} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <video src={card.media_url} className="h-full w-full object-cover" muted controls preload="metadata" />
                      )
                    ) : (
                      <ImageIcon className="h-6 w-6 text-muted-foreground" />
                    )}
                    {card.uploading && (
                      <div className="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1.5">
                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/30">
                          <div className="h-1 bg-white transition-all" style={{ width: `${card.progress}%` }} />
                        </div>
                        <p className="mt-1 text-center text-[10px] text-white tabular-nums">{card.progress}%</p>
                      </div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={card.uploading}
                      onClick={() => fileInput.current?.click()}
                    >
                      {card.uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                      {card.media_url ? t("replace") : t("upload")}
                    </Button>
                    <p className="text-[11px] text-muted-foreground">{CAROUSEL_MEDIA[mediaType].label}</p>
                  </div>
                  <input
                    ref={fileInput}
                    type="file"
                    accept={CAROUSEL_MEDIA[mediaType].mimeTypes.join(",")}
                    className="hidden"
                    onChange={(e) => {
                      void onFile(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </div>
              </Field>

              {/* Text */}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("cardTitle")}>
                  <Input
                    value={card.title}
                    onChange={(e) => updateCard(active, { title: e.target.value })}
                    placeholder="iPhone Collection"
                    maxLength={60}
                  />
                </Field>
                <Field
                  label={t("cardDescription")}
                  error={issueFor(active, "description")?.message}
                  counter={`${cardText.length}/${CAROUSEL_LIMITS.cardBodyMaxLength}`}
                >
                  <Input
                    value={card.description}
                    onChange={(e) => updateCard(active, { description: e.target.value })}
                    placeholder={t("descriptionPlaceholder")}
                    maxLength={CAROUSEL_LIMITS.cardBodyMaxLength}
                  />
                </Field>
              </div>
              <p className="-mt-2 text-[11px] text-muted-foreground">{t("titleNote")}</p>

              {/* Buttons */}
              <div className="space-y-3">
                {buttonTypes.map((type, b) => {
                  const v = card.buttons[b] ?? emptyButton();
                  const err = issueFor(active, `button_${b}`)?.message;
                  return (
                    <div key={b} className="grid gap-3 sm:grid-cols-2">
                      <Field label={t("buttonLabel", { n: b + 1, type: t(type === "URL" ? "btnUrl" : type === "PHONE_NUMBER" ? "btnPhone" : "btnQuickReply") })} error={err}>
                        <Input
                          value={v.text}
                          onChange={(e) => updateButton(active, b, { text: e.target.value })}
                          placeholder={type === "URL" ? "Shop Now" : type === "PHONE_NUMBER" ? "Call us" : "Interested"}
                          maxLength={CAROUSEL_LIMITS.buttonTextMaxLength}
                        />
                      </Field>
                      {type === "URL" && (
                        <Field label={t("destinationUrl")}>
                          <Input
                            value={v.url}
                            onChange={(e) => updateButton(active, b, { url: e.target.value.trim() })}
                            placeholder="https://example.com/iphone"
                            inputMode="url"
                          />
                        </Field>
                      )}
                      {type === "PHONE_NUMBER" && (
                        <Field label={t("phoneNumber")}>
                          <Input
                            value={v.phone}
                            onChange={(e) => updateButton(active, b, { phone: e.target.value })}
                            placeholder="+919876543210"
                            inputMode="tel"
                          />
                        </Field>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="text-xs text-muted-foreground">
            {showErrors && issues.length > 0 ? t("issueCount", { count: issues.length }) : t("reviewNote")}
          </p>
          <Button onClick={review} disabled={submitting}>
            <Send className="h-4 w-4" />
            {editId ? t("saveChanges") : t("submit")}
          </Button>
        </div>
      </div>

      {/* Live preview */}
      <aside className="lg:sticky lg:top-4 lg:self-start">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("preview")}</p>
        <WhatsAppCarouselPreview
          body={previewBody}
          cards={previewCards}
          activeIndex={active}
          onCardClick={setActive}
        />
        <p className="mt-2 text-center text-[11px] text-muted-foreground">{t("previewHint")}</p>
      </aside>

      <Dialog open={confirmOpen} onOpenChange={(o) => !submitting && setConfirmOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("confirmTitle")}</DialogTitle>
            <DialogDescription>{t("confirmBody", { name, count: cards.length })}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-xs text-muted-foreground">
            <li>• {t("confirmPoint1")}</li>
            <li>• {t("confirmPoint2")}</li>
            <li>• {t("confirmPoint3")}</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={submitting}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void submit()} disabled={submitting}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {submitting ? t("submitting") : t("submitNow")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Section({
  step,
  title,
  hint,
  aside,
  children,
}: {
  step: number;
  title: string;
  hint?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
            {step}
          </span>
          <div>
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
            {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
          </div>
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  hint,
  error,
  counter,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  counter?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-xs font-medium text-foreground">{label}</label>
        {counter && <span className="text-[11px] tabular-nums text-muted-foreground">{counter}</span>}
      </div>
      {children}
      {error ? (
        <p className="text-xs text-red-500">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

function IconBtn({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        "rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40",
        danger && "hover:text-red-500",
      )}
    >
      {children}
    </button>
  );
}
