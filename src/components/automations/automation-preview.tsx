"use client"

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useFormatter, useTranslations } from "next-intl"
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Clock,
  FileText,
  FlaskConical,
  GitBranch,
  Hourglass,
  Info,
  PencilLine,
  Play,
  RotateCcw,
  SendHorizontal,
  Tag as TagIcon,
  UserCheck,
  Webhook,
  X,
  Zap,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InteractivePreview } from "@/components/interactive/interactive-preview"
import { cn } from "@/lib/utils"
import {
  isMessageTrigger,
  simulateConversation,
  type SimDefinition,
  type SimEvent,
  type SimResult,
  type SimStep,
  type SimTurn,
  type StepRunState,
  type TriggerMatch,
} from "@/lib/automations/simulate"
import {
  validateStepsForActivation,
  validateTriggerForActivation,
  type ValidationIssue,
} from "@/lib/automations/validate"
import { useResources } from "./automation-resources"

// ------------------------------------------------------------
// Live preview for the automation builder.
//
// A dry run of the automation being edited, rendered as the WhatsApp
// conversation the customer would see plus the CRM side effects. It re-runs
// on every edit (the simulator is a pure function, see
// lib/automations/simulate.ts), replaying the customer replies the author
// already typed so a multi-step menu doesn't have to be re-clicked after
// each tweak. Nothing here talks to the database, Meta or a webhook.
// ------------------------------------------------------------

/** What the author controls about the test run. `null` = use the suggestion. */
export interface PreviewSetup {
  name: string | null
  phone: string
  email: string
  company: string
  tag_ids: string[]
  replyId: string | null
  tagId: string | null
  /** `datetime-local` value; empty = the moment the chat started. */
  time: string
}

const DEFAULT_SETUP: PreviewSetup = {
  name: null,
  phone: "+1 555 0100",
  email: "",
  company: "",
  tag_ids: [],
  replyId: null,
  tagId: null,
  time: "",
}

function firstString(v: unknown): string {
  return Array.isArray(v) && typeof v[0] === "string" ? v[0] : ""
}

export interface AutomationSimulation {
  setup: PreviewSetup
  setSetup: (patch: Partial<PreviewSetup>) => void
  result: SimResult
  issues: ValidationIssue[]
  messageTrigger: boolean
  contactName: string
  /** The customer sends a message: it joins the chat like a real inbound. */
  sendText: (text: string) => void
  /** The customer taps a button / list row on any bot message. */
  tapReply: (reply: { id: string; title: string }) => void
  /** Event triggers (tag added, assignment, schedule) fire once more. */
  fireEvent: () => void
  reset: () => void
}

/**
 * Owns the preview conversation and runs the simulator over it. Lives in
 * the builder (not the panel) so the step cards can show what ran.
 *
 * The conversation is a list of turns (customer messages / trigger
 * events). Until the author sends anything, it is a single suggested
 * opening turn that tracks the trigger (e.g. the first keyword), so the
 * preview is useful the moment the panel opens.
 */
export function useAutomationSimulation(def: SimDefinition): AutomationSimulation {
  const t = useTranslations("Automations.livePreview")
  const [setup, setSetupState] = useState<PreviewSetup>(DEFAULT_SETUP)
  const [turns, setTurns] = useState<SimTurn[] | null>(null)
  const [startedAt, setStartedAt] = useState(() => new Date())

  const messageTrigger = isMessageTrigger(def.trigger_type)
  const cfg = def.trigger_config

  const contactName = setup.name ?? t("sample.name")
  const replyId = setup.replyId ?? (firstString(cfg.reply_ids) || undefined)

  const openingTurns = useMemo((): SimTurn[] => {
    if (!messageTrigger) return [{ kind: "event" }]
    if (def.trigger_type === "keyword_match" && firstString(cfg.keywords)) {
      return [{ kind: "message", text: firstString(cfg.keywords) }]
    }
    if (def.trigger_type === "interactive_reply") {
      return [{ kind: "message", text: t("sample.tap"), reply_id: replyId }]
    }
    return [{ kind: "message", text: t("sample.message") }]
  }, [messageTrigger, def.trigger_type, cfg.keywords, replyId, t])

  const conversation = turns ?? openingTurns

  const base = useMemo(() => {
    const parsed = setup.time ? new Date(setup.time) : null
    return {
      contact: {
        name: contactName,
        phone: setup.phone,
        email: setup.email,
        company: setup.company,
        tag_ids: setup.tag_ids,
      },
      tag_id: setup.tagId ?? ((cfg.tag_id as string | undefined) || undefined),
      now: parsed && !Number.isNaN(parsed.getTime()) ? parsed : startedAt,
    }
  }, [setup, contactName, cfg.tag_id, startedAt])

  const result = useMemo(
    () => simulateConversation(def, base, conversation),
    [def, base, conversation],
  )

  /** Append a turn, stamped with how long after the start it happened. */
  const append = (turn: SimTurn) =>
    setTurns([...conversation, { ...turn, offsetMs: Date.now() - startedAt.getTime() }])

  const issues = useMemo(
    () => [
      ...validateTriggerForActivation(def.trigger_type, def.trigger_config),
      ...validateStepsForActivation(def.steps),
    ],
    [def],
  )

  return {
    setup,
    setSetup: (patch) => setSetupState((s) => ({ ...s, ...patch })),
    result,
    issues,
    messageTrigger,
    contactName,
    sendText: (text) => append({ kind: "message", text }),
    tapReply: ({ id, title }) => append({ kind: "message", text: title, reply_id: id }),
    fireEvent: () => append({ kind: "event" }),
    reset: () => {
      setSetupState(DEFAULT_SETUP)
      setTurns(null)
      setStartedAt(new Date())
    },
  }
}

// ------------------------------------------------------------
// Step-card integration: which steps ran in the preview.
// ------------------------------------------------------------

const StepStatesContext = createContext<Record<string, StepRunState> | null>(null)

export function PreviewStepStatesProvider({
  states,
  children,
}: {
  states: Record<string, StepRunState> | null
  children: ReactNode
}) {
  return <StepStatesContext.Provider value={states}>{children}</StepStatesContext.Provider>
}

export function PreviewStepBadge({ cid }: { cid: string }) {
  const t = useTranslations("Automations.livePreview.stepState")
  const states = useContext(StepStatesContext)
  const state = states?.[cid]
  if (!state) return null
  const tone =
    state === "ran"
      ? "bg-emerald-500"
      : state === "failed"
        ? "bg-rose-500"
        : "bg-amber-500 animate-pulse"
  return (
    <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center" title={t(state)}>
      <span className={cn("h-2 w-2 rounded-full", tone)} aria-hidden />
      <span className="sr-only">{t(state)}</span>
    </span>
  )
}

/** Resolve an activation issue path (`steps[0].yes.steps[1].text`) to its step. */
export function stepForIssuePath(steps: SimStep[], path: string): SimStep | undefined {
  let list: SimStep[] | undefined = steps
  let found: SimStep | undefined
  for (const m of path.matchAll(/(?:(yes|no)\.)?steps\[(\d+)\]/g)) {
    if (m[1] && found) list = found.branches?.[m[1] as "yes" | "no"]
    found = list?.[Number(m[2])]
    if (!found) return undefined
  }
  return found
}

function findStep(steps: SimStep[], cid: string): SimStep | undefined {
  for (const s of steps) {
    if (s.cid === cid) return s
    const inBranch =
      (s.branches && (findStep(s.branches.yes, cid) ?? findStep(s.branches.no, cid))) ||
      undefined
    if (inBranch) return inBranch
  }
  return undefined
}

// ------------------------------------------------------------
// Panel
// ------------------------------------------------------------

export function AutomationPreviewPanel({
  sim,
  definition,
  onClose,
  onFocusStep,
}: {
  sim: AutomationSimulation
  definition: SimDefinition
  onClose: () => void
  onFocusStep: (cid: string) => void
}) {
  const t = useTranslations("Automations.livePreview")
  const tb = useTranslations("Automations.builder")
  const { result } = sim
  const scrollRef = useRef<HTMLDivElement>(null)

  const stepLabel = (cid: string): string => {
    const s = findStep(definition.steps, cid)
    return s ? tb(`steps.${s.step_type}`) : ""
  }

  // Keep the newest event in view as the run grows or re-runs.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
  }, [result.events.length, result.status])

  return (
    <aside
      className="fixed inset-0 z-40 flex flex-col bg-background lg:static lg:z-auto lg:w-[400px] lg:flex-shrink-0 lg:border-l lg:border-border"
      aria-label={t("title")}
    >
      <div className="flex flex-shrink-0 items-start gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">{t("title")}</h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-600 dark:text-amber-300">
              <FlaskConical className="h-3 w-3" aria-hidden />
              {t("badge")}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{t("hint")}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={sim.reset} className="text-muted-foreground">
          <RotateCcw className="h-3.5 w-3.5" />
          {t("reset")}
        </Button>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={t("close")}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <SetupSection sim={sim} triggerType={definition.trigger_type} />

      {sim.issues.length > 0 && (
        <IssuesBanner issues={sim.issues} steps={definition.steps} onFocusStep={onFocusStep} />
      )}

      {/* Chat header, styled after a phone's conversation header. */}
      <div className="flex flex-shrink-0 items-center gap-2.5 border-b border-border bg-card px-4 py-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
          {(sim.contactName.trim()[0] ?? "?").toUpperCase()}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{sim.contactName}</p>
          <p className="truncate text-[11px] text-muted-foreground">{sim.setup.phone}</p>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto bg-muted/40 px-3 py-4"
        aria-live="polite"
      >
        <div className="flex flex-col gap-2.5">
          {result.triggerNeverDispatched && (
            <Notice tone="warn" icon={AlertTriangle}>
              {t("chat.neverDispatched")}
            </Notice>
          )}
          {result.events.map((event, i) => (
            <EventRow
              key={i}
              event={event}
              sim={sim}
              isLatestAwaiting={
                result.status === "awaiting_reply" &&
                event.kind === "action" &&
                event.cid === result.awaiting?.cid &&
                i === result.events.length - 2
              }
              stepLabel={stepLabel}
              onFocusStep={onFocusStep}
              triggerConfig={definition.trigger_config}
            />
          ))}
          {result.runs > 0 && definition.steps.length === 0 && (
            <Notice tone="info" icon={Info}>
              {t("chat.noSteps")}
            </Notice>
          )}
        </div>
      </div>

      <StatusBar result={result} />
      <Composer sim={sim} />
    </aside>
  )
}

// ------------------------------------------------------------
// Setup (test contact + clock)
// ------------------------------------------------------------

function SetupSection({
  sim,
  triggerType,
}: {
  sim: AutomationSimulation
  triggerType: SimDefinition["trigger_type"]
}) {
  const t = useTranslations("Automations.livePreview.setup")
  const format = useFormatter()
  const { tags } = useResources()
  const [open, setOpen] = useState(false)
  const { setup, setSetup } = sim

  const timeLabel = setup.time
    ? format.dateTime(new Date(setup.time), { dateStyle: "medium", timeStyle: "short" })
    : t("now")

  const fieldClass = "h-8 bg-muted text-sm text-foreground"

  return (
    <div className="flex-shrink-0 border-b border-border">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2 text-left transition-colors hover:bg-muted/50"
      >
        <span className="text-xs font-medium text-foreground">{t("title")}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
          {t("summary", { name: sim.contactName, tags: setup.tag_ids.length, time: timeLabel })}
        </span>
        <ChevronDown
          className={cn("h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <div className="max-h-[45vh] space-y-3 overflow-y-auto px-4 pb-4">
          <div className="grid grid-cols-2 gap-2">
            <SetupField label={t("name")}>
              <Input
                value={sim.contactName}
                onChange={(e) => setSetup({ name: e.target.value })}
                className={fieldClass}
              />
            </SetupField>
            <SetupField label={t("phone")}>
              <Input value={setup.phone} onChange={(e) => setSetup({ phone: e.target.value })} className={fieldClass} />
            </SetupField>
            <SetupField label={t("email")}>
              <Input
                type="email"
                value={setup.email}
                onChange={(e) => setSetup({ email: e.target.value })}
                className={fieldClass}
              />
            </SetupField>
            <SetupField label={t("company")}>
              <Input
                value={setup.company}
                onChange={(e) => setSetup({ company: e.target.value })}
                className={fieldClass}
              />
            </SetupField>
          </div>

          <SetupField label={t("tags")}>
            {tags.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">{t("noTags")}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => {
                  const on = setup.tag_ids.includes(tag.id)
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setSetup({
                          tag_ids: on
                            ? setup.tag_ids.filter((id) => id !== tag.id)
                            : [...setup.tag_ids, tag.id],
                        })
                      }
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-colors",
                        on
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tag.color }} aria-hidden />
                      {tag.name}
                    </button>
                  )
                })}
              </div>
            )}
          </SetupField>

          {triggerType === "tag_added" && tags.length > 0 && (
            <SetupField label={t("tagAdded")}>
              <select
                value={sim.setup.tagId ?? ""}
                onChange={(e) => setSetup({ tagId: e.target.value || null })}
                className="h-8 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
              >
                <option value="">{t("tagAddedAuto")}</option>
                {tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </select>
            </SetupField>
          )}

          {triggerType === "interactive_reply" && (
            <SetupField label={t("tappedId")}>
              <Input
                value={setup.replyId ?? ""}
                placeholder={t("tappedIdAuto")}
                onChange={(e) => setSetup({ replyId: e.target.value || null })}
                className={cn(fieldClass, "font-mono")}
              />
            </SetupField>
          )}

          <SetupField label={t("time")}>
            <div className="flex gap-2">
              <Input
                type="datetime-local"
                value={setup.time}
                onChange={(e) => setSetup({ time: e.target.value })}
                className={fieldClass}
              />
              {setup.time && (
                <Button variant="outline" size="sm" onClick={() => setSetup({ time: "" })}>
                  {t("useNow")}
                </Button>
              )}
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{t("timeHint")}</p>
          </SetupField>
        </div>
      )}
    </div>
  )
}

function SetupField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="mb-1 block text-[11px] font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

function IssuesBanner({
  issues,
  steps,
  onFocusStep,
}: {
  issues: ValidationIssue[]
  steps: SimStep[]
  onFocusStep: (cid: string) => void
}) {
  const t = useTranslations("Automations.livePreview")
  const tb = useTranslations("Automations.builder")
  const [open, setOpen] = useState(false)
  return (
    <div className="flex-shrink-0 border-b border-amber-500/30 bg-amber-500/10">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs text-amber-700 dark:text-amber-200"
      >
        <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
        <span className="flex-1">{t("issues", { count: issues.length })}</span>
        <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="space-y-1 px-4 pb-2">
          {issues.map((issue, i) => {
            const step = stepForIssuePath(steps, issue.path)
            const where = step
              ? tb(`steps.${step.step_type}`)
              : issue.path.startsWith("trigger")
                ? tb("trigger")
                : null
            return (
              <li key={i} className="text-[11px] text-amber-800 dark:text-amber-100">
                {step ? (
                  <button
                    type="button"
                    onClick={() => onFocusStep(step.cid)}
                    className="text-left underline-offset-2 hover:underline"
                  >
                    <span className="font-semibold">{where}:</span> {issue.message}
                  </button>
                ) : (
                  <>
                    {where && <span className="font-semibold">{where}: </span>}
                    {issue.message}
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// ------------------------------------------------------------
// Events
// ------------------------------------------------------------

function useResolvers() {
  const t = useTranslations("Automations.livePreview")
  const { tags, members, templates, customFields, pipelines, stages } = useResources()
  return {
    tag: (id: string) => tags.find((x) => x.id === id)?.name ?? t("unknownTag"),
    agent: (id?: string) => {
      const m = members.find((x) => x.user_id === id)
      return m ? m.full_name || m.email || m.user_id : t("unknownAgent")
    },
    template: (name: string, lang: string) =>
      templates.find((x) => x.name === name && (x.language ?? "en_US") === (lang || "en_US")) ??
      templates.find((x) => x.name === name),
    field: (field: string) => {
      if (field.startsWith("custom:")) {
        const id = field.slice("custom:".length)
        return customFields.find((f) => f.id === id)?.field_name ?? field
      }
      return t.has(`fields.${field}`) ? t(`fields.${field}`) : field
    },
    pipeline: (id: string) => pipelines.find((p) => p.id === id)?.name ?? t("unknownPipeline"),
    stage: (id: string) => stages.find((s) => s.id === id)?.name ?? t("unknownStage"),
  }
}

function EventRow({
  event,
  sim,
  isLatestAwaiting,
  stepLabel,
  onFocusStep,
  triggerConfig,
}: {
  event: SimEvent
  sim: AutomationSimulation
  isLatestAwaiting: boolean
  stepLabel: (cid: string) => string
  onFocusStep: (cid: string) => void
  triggerConfig: Record<string, unknown>
}) {
  const t = useTranslations("Automations.livePreview")
  const tb = useTranslations("Automations.builder")
  const format = useFormatter()
  const r = useResolvers()
  const time = (d: Date) => format.dateTime(d, { hour: "2-digit", minute: "2-digit" })

  switch (event.kind) {
    case "inbound":
      return (
        <Bubble
          side="in"
          time={time(event.at)}
          footer={
            event.role === "reply" ? (
              <span className="rounded bg-primary/10 px-1 text-primary">{t("chat.replyToMenu")}</span>
            ) : undefined
          }
        >
          <p className="whitespace-pre-wrap break-words">{event.text || " "}</p>
          {event.reply_id && (
            <p className="mt-1 text-[10px] text-muted-foreground">
              {t("chat.tappedId", { id: event.reply_id })}
            </p>
          )}
        </Bubble>
      )

    case "triggered":
      return (
        <SystemChip icon={Zap} tone="trigger">
          <span className="font-semibold">{t("chat.runLabel", { run: event.run })}</span>
          {" · "}
          {t("chat.triggered", { why: describeMatch(event.match, t) })}
        </SystemChip>
      )

    case "not_triggered":
      return (
        <SystemChip icon={CircleSlash} tone="muted">
          <span className="font-semibold">{t("chat.notTriggered")}</span>
          {" · "}
          {t(`chat.reasons.${event.reason}`, {
            text: event.text,
            id: event.reply_id ?? "",
            keywords: Array.isArray(triggerConfig.keywords) ? triggerConfig.keywords.join(", ") : "",
          })}
        </SystemChip>
      )

    case "system_trigger":
      return (
        <SystemChip icon={Zap} tone="trigger">
          {event.trigger === "tag_added"
            ? t("chat.triggerEvent.tag_added", { tag: event.tag_id ? r.tag(event.tag_id) : t("anyTag") })
            : event.trigger === "time_based"
              ? t("chat.triggerEvent.time_based", { schedule: String(triggerConfig.schedule ?? "") })
              : t("chat.triggerEvent.conversation_assigned")}
        </SystemChip>
      )

    case "wait":
      return (
        <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          <button
            type="button"
            onClick={() => onFocusStep(event.cid)}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 hover:bg-muted hover:text-foreground"
            title={t("chat.showStep")}
          >
            <Hourglass className="h-3 w-3" aria-hidden />
            {t("chat.waitLater", {
              amount: event.amount,
              unit: tb.has(`preview.units.${event.unit}`) ? tb(`preview.units.${event.unit}`) : event.unit,
            })}
            {" · "}
            {format.dateTime(event.resumeAt, { weekday: "short", hour: "2-digit", minute: "2-digit" })}
          </button>
          <span className="h-px flex-1 bg-border" />
        </div>
      )

    case "condition": {
      const tr = event.trace
      let detail: string
      switch (tr.subject) {
        case "tag_presence":
          detail = t("conditions.tag_presence", { tag: tr.tag_id ? r.tag(tr.tag_id) : t("anyTag") })
          break
        case "contact_field":
          detail =
            tr.actual === null
              ? t("conditions.contact_field_empty", { field: r.field(tr.field), expected: tr.expected })
              : t("conditions.contact_field", { field: r.field(tr.field), actual: tr.actual, expected: tr.expected })
          break
        case "message_content":
          detail = t("conditions.message_content", { needle: tr.needle })
          break
        case "time_of_day":
          detail = tr.validWindow
            ? t("conditions.time_of_day", { time: tr.localTime, zone: tr.timezone, window: tr.window })
            : t("conditions.time_invalid", { window: tr.window })
          break
        case "no_reply":
          detail = t("conditions.no_reply")
          break
        default:
          detail = t("conditions.unknown")
      }
      return (
        <button
          type="button"
          onClick={() => onFocusStep(event.cid)}
          title={t("chat.showStep")}
          className="mx-auto flex max-w-[90%] items-center gap-2 rounded-lg border border-amber-500/30 bg-card px-3 py-1.5 text-left text-[11px] shadow-sm transition-colors hover:border-amber-500/60"
        >
          <GitBranch className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" aria-hidden />
          <span className="min-w-0 text-muted-foreground">{detail}</span>
          <span
            className={cn(
              "ml-auto flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase",
              event.result ? "bg-primary/15 text-primary" : "bg-rose-500/15 text-rose-500",
            )}
          >
            {event.result ? t("conditions.yes") : t("conditions.no")}
          </span>
        </button>
      )
    }

    case "awaiting_reply":
      return (
        <Notice tone="info" icon={Clock}>
          {t("chat.awaiting")}
        </Notice>
      )

    case "failed": {
      const f = event.failure
      return (
        <div className="ml-auto w-[85%] rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs">
          <p className="flex items-center gap-1.5 font-semibold text-rose-600 dark:text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
            {t("chat.failed")}
          </p>
          <p className="mt-1 text-foreground">
            {f.code === "invalid_interactive" ? f.message : t(`failures.${f.code}`)}
          </p>
          <StepLink label={stepLabel(event.cid)} onClick={() => onFocusStep(event.cid)} />
        </div>
      )
    }

    case "action":
      return (
        <ActionRow
          event={event}
          sim={sim}
          isLatestAwaiting={isLatestAwaiting}
          time={time(event.at)}
          stepLabel={stepLabel(event.cid)}
          onFocusStep={() => onFocusStep(event.cid)}
          r={r}
        />
      )
  }
}

function ActionRow({
  event,
  sim,
  isLatestAwaiting,
  time,
  stepLabel,
  onFocusStep,
  r,
}: {
  event: Extract<SimEvent, { kind: "action" }>
  sim: AutomationSimulation
  isLatestAwaiting: boolean
  time: string
  stepLabel: string
  onFocusStep: () => void
  r: ReturnType<typeof useResolvers>
}) {
  const t = useTranslations("Automations.livePreview")
  const ti = useTranslations("Interactive")
  const a = event.action
  const windowWarning = event.outsideWindow ? (
    <p className="mt-1 flex gap-1 text-[10px] text-amber-600 dark:text-amber-300">
      <AlertTriangle className="mt-px h-3 w-3 flex-shrink-0" aria-hidden />
      {t("chat.outsideWindow")}
    </p>
  ) : null
  const varsWarning = (tokens: string[]) =>
    tokens.length > 0 ? (
      <p className="mt-1 flex gap-1 text-[10px] text-amber-600 dark:text-amber-300">
        <AlertTriangle className="mt-px h-3 w-3 flex-shrink-0" aria-hidden />
        {t("chat.unsupportedVars", {
          tokens: tokens.join(", "),
          supported: "{{message.text}}, {{vars.name}}",
        })}
      </p>
    ) : null

  switch (a.type) {
    case "send_message":
      return (
        <Bubble side="out" time={time} footer={<StepLink label={stepLabel} onClick={onFocusStep} />}>
          <p className="whitespace-pre-wrap break-words">{a.text}</p>
          {varsWarning(a.unsupported)}
          {windowWarning}
        </Bubble>
      )

    case "send_interactive":
      return (
        <div className="ml-auto flex max-w-[85%] flex-col items-end">
          <InteractivePreview
            payload={a.payload}
            className={cn("max-w-[280px]", isLatestAwaiting && "ring-2 ring-primary/50")}
            labels={{ body: ti("previewBody"), button: ti("previewButton"), menu: ti("previewMenu") }}
            onReply={sim.tapReply}
          />
          {windowWarning}
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <StepLink label={stepLabel} onClick={onFocusStep} />
            <span>{time}</span>
          </div>
        </div>
      )

    case "send_template": {
      const tmpl = r.template(a.template_name, a.language)
      return (
        <Bubble side="out" time={time} footer={<StepLink label={stepLabel} onClick={onFocusStep} />}>
          <p className="mb-1 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            <FileText className="h-3 w-3" aria-hidden />
            {a.template_name}
            {a.language ? ` · ${a.language}` : ""}
          </p>
          {tmpl ? (
            <>
              {tmpl.header_type === "text" && tmpl.header_content && (
                <p className="font-semibold">{tmpl.header_content}</p>
              )}
              <p className="whitespace-pre-wrap break-words">{tmpl.body_text}</p>
              {tmpl.footer_text && <p className="mt-1 text-[11px] text-muted-foreground">{tmpl.footer_text}</p>}
            </>
          ) : (
            <p className="text-[11px] italic text-muted-foreground">{t("chat.templateUnsynced")}</p>
          )}
        </Bubble>
      )
    }

    case "add_tag":
      return (
        <SystemChip icon={TagIcon} onClick={onFocusStep}>
          {a.alreadyPresent
            ? t("actions.add_tag_present", { tag: r.tag(a.tag_id) })
            : t("actions.add_tag", { tag: r.tag(a.tag_id) })}
        </SystemChip>
      )

    case "remove_tag":
      return (
        <SystemChip icon={TagIcon} onClick={onFocusStep}>
          {a.wasPresent
            ? t("actions.remove_tag", { tag: r.tag(a.tag_id) })
            : t("actions.remove_tag_absent", { tag: r.tag(a.tag_id) })}
        </SystemChip>
      )

    case "assign_conversation":
      return (
        <SystemChip icon={UserCheck} onClick={onFocusStep}>
          {a.mode === "round_robin"
            ? t("actions.assign_round_robin")
            : a.agent_id
              ? t("actions.assign_specific", { agent: r.agent(a.agent_id) })
              : t("actions.assign_none")}
        </SystemChip>
      )

    case "update_contact_field":
      return (
        <SystemChip icon={PencilLine} onClick={onFocusStep} tone={a.writable ? undefined : "muted"}>
          {a.writable
            ? t("actions.update_field", { field: r.field(a.field), value: a.value })
            : t("actions.update_field_blocked", { field: r.field(a.field) })}
          {varsWarning(a.unsupported)}
        </SystemChip>
      )

    case "create_deal":
      return (
        <SystemChip icon={Briefcase} onClick={onFocusStep}>
          {t("actions.create_deal", {
            title: a.title || "—",
            pipeline: r.pipeline(a.pipeline_id),
            stage: r.stage(a.stage_id),
          })}
        </SystemChip>
      )

    case "send_webhook":
      return (
        <SystemChip icon={Webhook} onClick={onFocusStep}>
          <span className="break-all">{t("actions.webhook", { url: a.url })}</span>
          <details className="mt-1 text-left" onClick={(e) => e.stopPropagation()}>
            <summary className="cursor-pointer text-[10px] text-muted-foreground">{t("chat.webhookBody")}</summary>
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-1.5 text-left font-mono text-[10px]">
              {a.body}
            </pre>
          </details>
        </SystemChip>
      )

    case "close_conversation":
      return (
        <SystemChip icon={CircleSlash} onClick={onFocusStep}>
          {t("actions.close")}
        </SystemChip>
      )
  }
}

/** Human wording for why a message / event fired the automation. */
function describeMatch(
  match: TriggerMatch,
  t: ReturnType<typeof useTranslations<"Automations.livePreview">>,
): string {
  switch (match.type) {
    case "keyword":
      return t("chat.triggeredBy.keyword", {
        keyword: match.keyword,
        matchType: t(`chat.matchTypes.${match.match_type}`),
      })
    case "reply_id":
      return t("chat.triggeredBy.reply_id", { id: match.id })
    default:
      return t(`chat.triggeredBy.${match.type}`)
  }
}

// ------------------------------------------------------------
// Building blocks
// ------------------------------------------------------------

function Bubble({
  side,
  time,
  footer,
  children,
}: {
  side: "in" | "out"
  time: string
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <div className={cn("flex max-w-[85%] flex-col", side === "out" ? "ml-auto items-end" : "items-start")}>
      <div
        className={cn(
          "rounded-lg px-3 py-1.5 text-sm text-foreground shadow-sm animate-in fade-in-50 duration-200",
          side === "out"
            ? "rounded-tr-sm bg-primary/15 ring-1 ring-primary/20"
            : "rounded-tl-sm bg-card ring-1 ring-border",
        )}
      >
        {children}
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
        {footer}
        <span>{time}</span>
      </div>
    </div>
  )
}

function StepLink({ label, onClick }: { label: string; onClick: () => void }) {
  const t = useTranslations("Automations.livePreview.chat")
  if (!label) return null
  return (
    <button
      type="button"
      onClick={onClick}
      title={t("showStep")}
      className="rounded px-1 text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
    >
      {label}
    </button>
  )
}

function SystemChip({
  icon: Icon,
  children,
  onClick,
  tone,
}: {
  icon: typeof Zap
  children: ReactNode
  onClick?: () => void
  tone?: "trigger" | "muted"
}) {
  const t = useTranslations("Automations.livePreview.chat")
  const className = cn(
    "mx-auto flex max-w-[90%] items-start gap-1.5 rounded-xl px-3 py-1 text-center text-[11px] shadow-sm animate-in fade-in-50 duration-200",
    tone === "trigger"
      ? "bg-blue-500/10 text-blue-700 ring-1 ring-blue-500/30 dark:text-blue-200"
      : tone === "muted"
        ? "bg-muted text-muted-foreground ring-1 ring-border"
        : "bg-card text-foreground ring-1 ring-border",
  )
  const inner = (
    <>
      <Icon className="mt-px h-3.5 w-3.5 flex-shrink-0 opacity-70" aria-hidden />
      <span className="min-w-0">{children}</span>
    </>
  )
  if (!onClick) return <div className={className}>{inner}</div>
  return (
    <div
      role="button"
      tabIndex={0}
      title={t("showStep")}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onClick()
        }
      }}
      className={cn(className, "cursor-pointer transition-colors hover:ring-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary")}
    >
      {inner}
    </div>
  )
}

function Notice({
  tone,
  icon: Icon,
  title,
  children,
}: {
  tone: "info" | "warn"
  icon: typeof Zap
  title?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "flex gap-2 rounded-lg px-3 py-2 text-xs animate-in fade-in-50 duration-200",
        tone === "warn"
          ? "border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-100"
          : "border border-border bg-card text-muted-foreground",
      )}
    >
      <Icon className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden />
      <div>
        {title && <p className="font-semibold">{title}</p>}
        <p>{children}</p>
      </div>
    </div>
  )
}

function StatusBar({ result }: { result: SimResult }) {
  const t = useTranslations("Automations.livePreview.status")
  const ran = Object.values(result.stepStates).filter((s) => s !== "failed").length
  const map = {
    completed: {
      icon: CheckCircle2,
      cls: "text-emerald-600 dark:text-emerald-400",
      text: ran === 0 ? t("noSteps") : t("completed", { count: ran }),
    },
    failed: { icon: AlertTriangle, cls: "text-rose-600 dark:text-rose-400", text: t("failed") },
    awaiting_reply: { icon: Clock, cls: "text-amber-600 dark:text-amber-400", text: t("awaiting_reply") },
    not_triggered: { icon: CircleSlash, cls: "text-muted-foreground", text: t("not_triggered") },
    idle: { icon: Info, cls: "text-muted-foreground", text: t("idle") },
  } as const
  const s = map[result.status]
  return (
    <div
      className={cn("flex flex-shrink-0 items-center gap-1.5 border-t border-border px-4 py-1.5 text-[11px]", s.cls)}
      role="status"
    >
      <s.icon className="h-3.5 w-3.5" aria-hidden />
      {s.text}
    </div>
  )
}

function Composer({ sim }: { sim: AutomationSimulation }) {
  const t = useTranslations("Automations.livePreview.composer")
  const [draft, setDraft] = useState("")
  const awaiting = sim.result.status === "awaiting_reply"

  const submit = () => {
    const text = draft.trim()
    if (!text) return
    sim.sendText(text)
    setDraft("")
  }

  return (
    <form
      className="flex-shrink-0 border-t border-border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={awaiting ? t("placeholderReply") : t("placeholderTrigger")}
          className="bg-muted text-foreground"
          aria-label={awaiting ? t("placeholderReply") : t("placeholderTrigger")}
        />
        <Button type="submit" size="icon" disabled={!draft.trim()} aria-label={t("send")}>
          <SendHorizontal className="h-4 w-4" />
        </Button>
        {/* Event triggers (tag added, assignment, schedule) aren't started
            by a typed message; let the author fire the event again. */}
        {!sim.messageTrigger && (
          <Button type="button" variant="outline" onClick={sim.fireEvent} className="flex-shrink-0">
            <Play className="h-4 w-4" />
            {t("fireTrigger")}
          </Button>
        )}
      </div>
      <p className="mt-1.5 text-[10px] text-muted-foreground">
        {sim.messageTrigger ? t("hintMessage") : t("hintEvent")}
      </p>
    </form>
  )
}
