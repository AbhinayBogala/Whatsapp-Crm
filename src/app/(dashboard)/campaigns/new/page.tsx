"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  GalleryHorizontalEnd,
  Loader2,
  Phone,
  Send,
  ShieldCheck,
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
import { Step2SelectAudience } from "@/components/broadcasts/step2-select-audience";
import { Step3Personalize } from "@/components/broadcasts/step3-personalize";
import { defaultScheduleValue } from "@/components/broadcasts/step4-schedule-send";
import { CarouselStrip, WhatsAppCarouselPreview, WhatsAppText } from "@/components/campaigns/carousel-preview";
import { useBroadcastSending, type VariableMapping } from "@/hooks/use-broadcast-sending";
import { useCan } from "@/hooks/use-can";
import type { AudienceConfig } from "@/lib/broadcast-audience";
import { validateScheduleTime } from "@/lib/broadcast-schedule-time";
import { summarizeAudience, type AudienceSummary } from "@/lib/campaigns/audience-summary";
import { createClient } from "@/lib/supabase/client";
import { extractTemplateVariables } from "@/lib/whatsapp/template-validators";
import { cn } from "@/lib/utils";
import type { MessageTemplate } from "@/types";

const STEPS = ["details", "template", "audience", "personalize", "review"] as const;

interface PhoneInfo {
  display_phone_number?: string;
  verified_name?: string;
}

export default function NewCampaignPage() {
  return (
    <Suspense fallback={<div className="h-64 animate-pulse rounded-xl border border-border bg-card" />}>
      <NewCampaignWizard />
    </Suspense>
  );
}

function NewCampaignWizard() {
  const t = useTranslations("Campaigns.wizard");
  const router = useRouter();
  const params = useSearchParams();
  const canSend = useCan("send-messages");
  const { createAndSendBroadcast, isProcessing, progress } = useBroadcastSending();

  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [phone, setPhone] = useState<PhoneInfo | null>(null);
  const [phoneState, setPhoneState] = useState<"loading" | "ok" | "missing">("loading");

  const [templates, setTemplates] = useState<MessageTemplate[] | null>(null);
  const [template, setTemplate] = useState<MessageTemplate | null>(null);
  const [audience, setAudience] = useState<AudienceConfig>({ type: "all" });
  const [variables, setVariables] = useState<Record<string, VariableMapping>>({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState("");
  const [timing, setTiming] = useState<"now" | "later">("now");
  const [scheduleValue, setScheduleValue] = useState(() => defaultScheduleValue());
  const [summary, setSummary] = useState<AudienceSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const hasVariables = template ? extractTemplateVariables(template.body_text).length > 0 : false;

  // The connected WhatsApp number (one per account).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/whatsapp/config")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.connected && data.phone_info) {
          setPhone(data.phone_info as PhoneInfo);
          setPhoneState("ok");
        } else setPhoneState("missing");
      })
      .catch(() => !cancelled && setPhoneState("missing"));
    return () => {
      cancelled = true;
    };
  }, []);

  // Approved carousel templates.
  useEffect(() => {
    let cancelled = false;
    createClient()
      .from("message_templates")
      .select("*")
      .eq("status", "APPROVED")
      .not("carousel_cards", "is", null)
      .order("created_at", { ascending: false })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          toast.error(error.message);
          setTemplates([]);
          return;
        }
        const list = (data ?? []) as MessageTemplate[];
        setTemplates(list);
        const wanted = params.get("template");
        const pre = wanted ? list.find((x) => x.id === wanted) : null;
        if (pre) setTemplate(pre);
      });
    return () => {
      cancelled = true;
    };
  }, [params]);

  // Recipient numbers for the review step.
  useEffect(() => {
    if (STEPS[step] !== "review") return;
    let cancelled = false;
    setSummary(null);
    setSummaryError(null);
    summarizeAudience(createClient(), audience)
      .then((s) => !cancelled && setSummary(s))
      .catch((err) => !cancelled && setSummaryError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [step, audience]);

  const scheduledDate = new Date(scheduleValue);
  const scheduleCheck = timing === "later" ? validateScheduleTime(scheduledDate) : "ok";
  const scheduleError =
    scheduleCheck === "too_soon"
      ? t("errTooSoon")
      : scheduleCheck === "too_far"
        ? t("errTooFar")
        : scheduleCheck === "invalid"
          ? t("errInvalidTime")
          : null;

  const previewBody = useMemo(() => {
    if (!template) return "";
    return template.body_text.replace(/\{\{([^}]+)\}\}/g, (m, key: string) => {
      const v = variables[key.trim()];
      if (!v) return m;
      if (v.type === "static") return v.value || m;
      return `[${v.value}]`;
    });
  }, [template, variables]);

  function next() {
    if (STEPS[step] === "details" && !name.trim()) {
      toast.error(t("nameRequired"));
      return;
    }
    if (STEPS[step] === "template" && !template) {
      toast.error(t("pickTemplate"));
      return;
    }
    let to = step + 1;
    if (STEPS[to] === "personalize" && !hasVariables) to++;
    setStep(to);
  }
  function back() {
    let to = step - 1;
    if (STEPS[to] === "personalize" && !hasVariables) to--;
    if (to < 0) router.push("/campaigns");
    else setStep(to);
  }

  async function send() {
    if (!template) return;
    setConfirmOpen(false);
    const scheduledAt = timing === "later" ? scheduledDate.toISOString() : undefined;
    try {
      const { broadcastId, interruption } = await createAndSendBroadcast({
        name: name.trim(),
        template,
        audience,
        variables,
        headerMediaUrl,
        scheduledAt,
        campaignType: "carousel",
        description,
      });
      if (scheduledAt) toast.success(t("scheduledToast"));
      else if (interruption) toast.warning(t("interruptedToast"));
      else toast.success(t("sentToast"));
      router.push(`/broadcasts/${broadcastId}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("sendFailed"));
    }
  }

  if (!canSend) {
    return <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">{t("noPermission")}</div>;
  }

  const visibleSteps = STEPS.filter((s) => s !== "personalize" || hasVariables);
  const current = STEPS[step];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Stepper */}
      <ol className="flex items-center gap-2 overflow-x-auto scrollbar-none">
        {visibleSteps.map((s, i) => {
          const index = STEPS.indexOf(s);
          const done = index < step;
          const on = index === step;
          return (
            <li key={s} className="flex shrink-0 items-center gap-2">
              <span
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold",
                  done ? "bg-primary text-primary-foreground" : on ? "border-2 border-primary text-primary" : "border border-border text-muted-foreground",
                )}
              >
                {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={cn("text-sm", on ? "font-medium text-foreground" : "text-muted-foreground")}>
                {t(`steps.${s}`)}
              </span>
              {i < visibleSteps.length - 1 && <span className="mx-1 h-px w-6 bg-border sm:w-10" />}
            </li>
          );
        })}
      </ol>

      {current === "details" && (
        <Panel title={t("detailsTitle")} hint={t("detailsHint")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <LabeledField label={t("campaignName")}>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("campaignNamePlaceholder")} maxLength={120} />
            </LabeledField>
            <LabeledField label={t("category")}>
              <div className="flex h-9 items-center rounded-md border border-input bg-muted/40 px-3 text-sm text-foreground">
                {t("marketing")}
              </div>
            </LabeledField>
          </div>
          <LabeledField label={t("description")} hint={t("optional")}>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={2}
              placeholder={t("descriptionPlaceholder")}
              className="w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus:border-primary/50"
            />
          </LabeledField>
          <LabeledField label={t("sendFrom")}>
            <div className="flex items-center gap-3 rounded-md border border-input px-3 py-2.5 text-sm">
              <Phone className="h-4 w-4 text-primary" />
              {phoneState === "loading" ? (
                <span className="text-muted-foreground">{t("loadingNumber")}</span>
              ) : phoneState === "ok" ? (
                <span className="text-foreground">
                  {phone?.verified_name ? `${phone.verified_name} · ` : ""}
                  {phone?.display_phone_number}
                </span>
              ) : (
                <span className="text-red-500">{t("numberMissing")}</span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">{t("oneNumberNote")}</p>
          </LabeledField>
        </Panel>
      )}

      {current === "template" && (
        <Panel title={t("templateTitle")} hint={t("templateHint")}>
          {templates === null ? (
            <div className="grid gap-3 md:grid-cols-2">
              {[0, 1].map((i) => (
                <div key={i} className="h-56 animate-pulse rounded-xl border border-border bg-muted/30" />
              ))}
            </div>
          ) : templates.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <GalleryHorizontalEnd className="h-8 w-8 text-muted-foreground" />
              <p className="mt-3 text-sm font-medium text-foreground">{t("noTemplatesTitle")}</p>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">{t("noTemplatesBody")}</p>
              <Button variant="outline" size="sm" className="mt-4" onClick={() => router.push("/campaigns/templates")}>
                {t("goToTemplates")}
              </Button>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {templates.map((tpl) => {
                const on = template?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setTemplate(tpl);
                      setVariables({});
                    }}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors",
                      on ? "border-primary ring-1 ring-primary/40" : "border-border hover:bg-muted/40",
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-sm font-medium text-foreground">{tpl.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t("cards", { count: tpl.carousel_cards?.length ?? 0 })} · {tpl.language}
                      </span>
                    </div>
                    <p className="mb-2 line-clamp-2 text-xs text-muted-foreground">
                      <WhatsAppText text={tpl.body_text} />
                    </p>
                    <CarouselStrip cards={tpl.carousel_cards ?? []} cardWidth={140} />
                  </button>
                );
              })}
            </div>
          )}
        </Panel>
      )}

      {current === "audience" && (
        <Step2SelectAudience audience={audience} onUpdate={setAudience} onNext={next} onBack={back} />
      )}

      {current === "personalize" && template && (
        <Step3Personalize
          template={template}
          variables={variables}
          onUpdate={setVariables}
          headerMediaUrl={headerMediaUrl}
          onHeaderMediaUrlChange={setHeaderMediaUrl}
          onNext={next}
          onBack={back}
        />
      )}

      {current === "review" && template && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            <Panel title={t("reviewTitle")} hint={t("reviewHint")}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label={t("totalRecipients")} value={summary?.total} />
                <Stat label={t("validNumbers")} value={summary?.valid} tone="good" />
                <Stat label={t("invalidNumbers")} value={summary?.invalid} tone={summary?.invalid ? "bad" : undefined} />
                <Stat label={t("messages")} value={summary?.valid} />
              </div>
              {summaryError && <p className="text-xs text-red-500">{summaryError}</p>}
              {summary && summary.invalid > 0 && (
                <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {t("invalidNote", { count: summary.invalid })}
                </p>
              )}
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <Row label={t("campaignName")} value={name} />
                <Row label={t("templateLabel")} value={`${template.name} (${template.language})`} />
                <Row label={t("cardsLabel")} value={String(template.carousel_cards?.length ?? 0)} />
                <Row
                  label={t("sendFrom")}
                  value={phone?.display_phone_number ?? "—"}
                />
              </dl>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                {t("optOutNote")}
              </p>
            </Panel>

            <Panel title={t("whenTitle")}>
              <div className="grid gap-3 sm:grid-cols-2">
                {(["now", "later"] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isProcessing}
                    onClick={() => setTiming(opt)}
                    className={cn(
                      "flex items-start gap-3 rounded-xl border p-3 text-left",
                      timing === opt ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/40",
                    )}
                  >
                    {opt === "now" ? <Send className="mt-0.5 h-4 w-4 text-primary" /> : <CalendarClock className="mt-0.5 h-4 w-4 text-primary" />}
                    <span>
                      <span className="block text-sm font-medium text-foreground">{t(opt === "now" ? "sendNow" : "schedule")}</span>
                      <span className="block text-xs text-muted-foreground">{t(opt === "now" ? "sendNowHint" : "scheduleHint")}</span>
                    </span>
                  </button>
                ))}
              </div>
              {timing === "later" && (
                <div className="max-w-xs space-y-1">
                  <Input
                    type="datetime-local"
                    value={scheduleValue}
                    onChange={(e) => setScheduleValue(e.target.value)}
                    disabled={isProcessing}
                  />
                  <p className={cn("text-xs", scheduleError ? "text-red-500" : "text-muted-foreground")}>
                    {scheduleError ?? t("timezone", { tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}
                  </p>
                </div>
              )}
            </Panel>

            {isProcessing && (
              <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 font-medium text-foreground">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    {t("sending")}
                  </span>
                  <span className="text-xs font-medium tabular-nums text-primary">{progress}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-muted">
                  <div className="h-1.5 rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{t("keepOpen")}</p>
              </div>
            )}
          </div>

          <aside className="lg:sticky lg:top-4 lg:self-start">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("preview")}</p>
            <WhatsAppCarouselPreview
              body={previewBody}
              cards={template.carousel_cards ?? []}
              businessName={phone?.verified_name}
            />
          </aside>
        </div>
      )}

      {/* Navigation (the audience and personalize steps have their own) */}
      {current !== "audience" && current !== "personalize" && (
        <div className="flex items-center justify-between border-t border-border pt-4">
          <Button variant="outline" onClick={back} disabled={isProcessing}>
            <ArrowLeft className="h-4 w-4" />
            {t("back")}
          </Button>
          {current === "review" ? (
            <Button
              onClick={() => setConfirmOpen(true)}
              disabled={isProcessing || !summary || summary.valid === 0 || !!scheduleError || phoneState === "loading"}
            >
              {timing === "later" ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
              {timing === "later" ? t("scheduleCampaign") : t("sendCampaign")}
            </Button>
          ) : (
            <Button onClick={next}>
              {t("next")}
              <ArrowRight className="h-4 w-4" />
            </Button>
          )}
        </div>
      )}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t(timing === "later" ? "confirmScheduleTitle" : "confirmSendTitle")}</DialogTitle>
            <DialogDescription>
              {timing === "later"
                ? t("confirmScheduleBody", {
                    count: summary?.valid ?? 0,
                    template: template?.name ?? "",
                    when: scheduledDate.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
                  })
                : t("confirmSendBody", { count: summary?.valid ?? 0, template: template?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void send()}>
              {timing === "later" ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
              {t(timing === "later" ? "scheduleCampaign" : "sendCampaign")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div>
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function LabeledField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="flex items-baseline gap-1.5 text-xs font-medium text-foreground">
        {label}
        {hint && <span className="font-normal text-muted-foreground">({hint})</span>}
      </label>
      {children}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | undefined; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      {value === undefined ? (
        <div className="mt-1 h-5 w-10 animate-pulse rounded bg-muted" />
      ) : (
        <p
          className={cn(
            "mt-0.5 text-lg font-semibold tabular-nums",
            tone === "good" && "text-emerald-600 dark:text-emerald-400",
            tone === "bad" && "text-red-500",
            !tone && "text-foreground",
          )}
        >
          {value.toLocaleString()}
        </p>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="truncate text-foreground">{value}</dd>
    </div>
  );
}
