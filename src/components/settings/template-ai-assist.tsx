'use client';

import { useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  Sparkles,
  ScanSearch,
  Loader2,
  X,
  ArrowLeft,
  Megaphone,
  ReceiptText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Lightbulb,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { MessageTemplate, TemplateButton } from '@/types';
import type {
  DraftCategory,
  RuleIssueCode,
  TemplateAnalysis,
  TemplateDraft,
} from '@/lib/ai/template-assist';
import { IDEA_MAX_LENGTH } from '@/lib/ai/template-assist';

export interface AssistFormView {
  category: MessageTemplate['category'];
  language: string;
  header_format: string;
  header_content: string;
  body_text: string;
  body_samples: string[];
  footer_text: string;
  buttons: TemplateButton[];
}

interface Props {
  form: AssistFormView;
  categoryLocked: boolean;
  /** The body field itself (textarea, hint, samples), rendered between the panels. */
  children: ReactNode;
  label: ReactNode;
  onApplyDraft: (draft: TemplateDraft, category: DraftCategory) => void;
  onChangeCategory: (category: MessageTemplate['category']) => void;
}

const RATE_LIMITED = '__rate_limited__';

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // The provider's own rate-limit text is long and technical.
    throw new Error(data.code === 'rate_limited' || res.status === 429 ? RATE_LIMITED : typeof data.error === 'string' ? data.error : '');
  }
  return data as T;
}

/**
 * AI help next to a template's body: "AI draft" writes or converts the
 * whole template for a category chosen first (Marketing or Utility);
 * "AI analyse" reviews the current template for Meta approval.
 */
export function TemplateAiAssist({
  form,
  categoryLocked,
  children,
  label,
  onApplyDraft,
  onChangeCategory,
}: Props) {
  const t = useTranslations('Settings.templates.ai');
  const tc = useTranslations('Settings.templates');
  const locale = useLocale();

  const errorText = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : '';
    return msg === RATE_LIMITED ? t('rateLimited') : msg || fallback;
  };

  const lockedDraftCategory: DraftCategory | null =
    categoryLocked && (form.category === 'Marketing' || form.category === 'Utility')
      ? form.category
      : null;
  // A template locked to Authentication can't be drafted as anything else.
  const canDraft = !categoryLocked || lockedDraftCategory !== null;

  const [draftOpen, setDraftOpen] = useState(false);
  const [draftCategory, setDraftCategory] = useState<DraftCategory | null>(null);
  const [idea, setIdea] = useState('');
  const [drafting, setDrafting] = useState(false);
  // The body the AI last wrote, while it is still what the form holds:
  // clicking again then asks for a fresh version instead of the same one.
  const [lastDraft, setLastDraft] = useState<{
    body: string;
    category: DraftCategory;
    removed: string[];
    notUtility: boolean;
    offerWords: string[];
    /** The user's own message the draft was written from. */
    source: string;
  } | null>(null);

  const [analysing, setAnalysing] = useState(false);
  const [analysis, setAnalysis] = useState<TemplateAnalysis | null>(null);
  const [ruleIssues, setRuleIssues] = useState<RuleIssueCode[]>([]);

  const isRegenerate =
    lastDraft !== null &&
    lastDraft.category === draftCategory &&
    lastDraft.body === form.body_text;

  // Reopening keeps the category and message chosen last time.
  const openDraft = () => {
    setDraftOpen(true);
    if (lockedDraftCategory) setDraftCategory(lockedDraftCategory);
  };

  const runDraft = async () => {
    if (!draftCategory) return;
    if (!idea.trim() && !form.body_text.trim()) {
      toast.error(t('ideaRequired'));
      return;
    }
    setDrafting(true);
    try {
      const { draft, offer_words: offerWords } = await postJson<{
        draft: TemplateDraft;
        offer_words?: string[];
      }>('/api/ai/template-draft', {
        category: draftCategory,
        idea,
        current_body: form.body_text,
        previous_draft: isRegenerate ? lastDraft?.body : '',
        language: form.language,
      });
      onApplyDraft(draft, draftCategory);
      setLastDraft({
        body: draft.body_text,
        category: draftCategory,
        removed: draft.removed_points ?? [],
        notUtility: draft.not_utility === true,
        offerWords: offerWords ?? [],
        source: isRegenerate && lastDraft ? lastDraft.source : idea.trim() || form.body_text,
      });
      setAnalysis(null);
      setRuleIssues([]);
      toast.success(t('draftApplied', { category: tc(`categoryLabels.${draftCategory}`) }));
    } catch (err) {
      toast.error(errorText(err, t('draftFailed')));
    } finally {
      setDrafting(false);
    }
  };

  const runAnalyse = async () => {
    if (!form.body_text.trim()) {
      toast.error(t('bodyRequired'));
      return;
    }
    setAnalysing(true);
    try {
      const data = await postJson<{ analysis: TemplateAnalysis; rule_issues: RuleIssueCode[] }>(
        '/api/ai/template-analyse',
        {
          category: form.category,
          language: form.language,
          header_format: form.header_format,
          header_text: form.header_format === 'text' ? form.header_content : '',
          body_text: form.body_text,
          body_samples: form.body_samples,
          footer_text: form.footer_text,
          buttons: form.buttons,
          ui_locale: locale,
        },
      );
      setAnalysis(data.analysis);
      setRuleIssues(data.rule_issues ?? []);
    } catch (err) {
      toast.error(errorText(err, t('analyseFailed')));
    } finally {
      setAnalysing(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">{label}</div>
        {canDraft && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => (draftOpen ? setDraftOpen(false) : openDraft())}
            className="h-7 gap-1.5 border-primary/40 text-xs text-primary hover:bg-primary/10"
          >
            <Sparkles className="size-3.5" />
            {t('draftButton')}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={runAnalyse}
          disabled={analysing}
          className="h-7 gap-1.5 text-xs"
        >
          {analysing ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ScanSearch className="size-3.5" />
          )}
          {analysing ? t('analysing') : t('analyseButton')}
        </Button>
      </div>

      {draftOpen && (
        <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <div className="flex items-center gap-2">
            {draftCategory && !lockedDraftCategory && (
              <button
                type="button"
                onClick={() => setDraftCategory(null)}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                aria-label={t('back')}
                title={t('back')}
              >
                <ArrowLeft className="size-4" />
              </button>
            )}
            <Sparkles className="size-4 text-primary" />
            <p className="flex-1 text-sm font-medium text-foreground">
              {draftCategory
                ? t('ideaTitle', { category: tc(`categoryLabels.${draftCategory}`) })
                : t('chooseTitle')}
            </p>
            <button
              type="button"
              onClick={() => setDraftOpen(false)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={t('close')}
              title={t('close')}
            >
              <X className="size-4" />
            </button>
          </div>

          {!draftCategory ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  ['Marketing', Megaphone, 'marketingDesc'],
                  ['Utility', ReceiptText, 'utilityDesc'],
                ] as const
              ).map(([cat, Icon, descKey]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setDraftCategory(cat)}
                  className="flex items-start gap-2.5 rounded-md border border-border bg-background p-3 text-left transition-colors hover:border-primary/60 hover:bg-primary/5"
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span>
                    <span className="block text-sm font-medium text-foreground">
                      {tc(`categoryLabels.${cat}`)}
                    </span>
                    <span className="block text-[11px] leading-relaxed text-muted-foreground">
                      {t(descKey)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <>
              <Textarea
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                placeholder={
                  draftCategory === 'Marketing' ? t('ideaPlaceholderMarketing') : t('ideaPlaceholderUtility')
                }
                rows={3}
                maxLength={IDEA_MAX_LENGTH}
                className="resize-none border-border bg-background text-foreground placeholder:text-muted-foreground"
                autoFocus
              />
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {isRegenerate
                  ? t('regenerateHint')
                  : form.body_text.trim()
                    ? t('ideaHintConvert')
                    : t('ideaHint')}
              </p>
              {isRegenerate && lastDraft && lastDraft.category === 'Utility' && (
                <UtilityNote
                  removed={lastDraft.removed}
                  notUtility={lastDraft.notUtility || lastDraft.offerWords.length > 0}
                  onUseMarketing={
                    lockedDraftCategory
                      ? undefined
                      : () => {
                          setDraftCategory('Marketing');
                          setIdea(lastDraft.source);
                        }
                  }
                />
              )}
              <div className="flex justify-end">
                <Button type="button" size="sm" onClick={runDraft} disabled={drafting} className="gap-1.5">
                  {drafting ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                  {drafting
                    ? t('drafting')
                    : isRegenerate
                      ? t('regenerate')
                      : form.body_text.trim() && !idea.trim()
                        ? t('convert')
                        : t('generate')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {children}

      {analysis && (
        <AnalysisCard
          analysis={analysis}
          ruleIssues={ruleIssues}
          chosenCategory={form.category}
          categoryLocked={categoryLocked}
          onChangeCategory={(c) => {
            onChangeCategory(c);
            setAnalysis({ ...analysis, category_ok: true });
          }}
          onClose={() => setAnalysis(null)}
        />
      )}
    </div>
  );
}

/** What a Utility conversion left out, and whether Utility fits at all. */
function UtilityNote({
  removed,
  notUtility,
  onUseMarketing,
}: {
  removed: string[];
  notUtility: boolean;
  onUseMarketing?: () => void;
}) {
  const t = useTranslations('Settings.templates.ai');
  if (removed.length === 0 && !notUtility) {
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="size-3.5" />
        {t('utilityClean')}
      </p>
    );
  }
  return (
    <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
      {removed.length > 0 && (
        <>
          <p className="font-medium">{t('removedTitle')}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {removed.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </>
      )}
      {notUtility && <p>{t('notUtility')}</p>}
      {(notUtility || removed.length > 0) && onUseMarketing && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-6 text-[11px]"
          onClick={onUseMarketing}
        >
          {t('useMarketing')}
        </Button>
      )}
    </div>
  );
}

function AnalysisCard({
  analysis,
  ruleIssues,
  chosenCategory,
  categoryLocked,
  onChangeCategory,
  onClose,
}: {
  analysis: TemplateAnalysis;
  ruleIssues: RuleIssueCode[];
  chosenCategory: MessageTemplate['category'];
  categoryLocked: boolean;
  onChangeCategory: (c: MessageTemplate['category']) => void;
  onClose: () => void;
}) {
  const t = useTranslations('Settings.templates.ai');
  const tc = useTranslations('Settings.templates');

  const tone =
    analysis.verdict === 'likely_approved'
      ? { Icon: CheckCircle2, cls: 'text-emerald-500', bar: 'bg-emerald-500' }
      : analysis.verdict === 'needs_changes'
        ? { Icon: AlertTriangle, cls: 'text-amber-500', bar: 'bg-amber-500' }
        : { Icon: XCircle, cls: 'text-red-500', bar: 'bg-red-500' };

  const sevCls: Record<string, string> = {
    high: 'border-red-500/40 text-red-500',
    medium: 'border-amber-500/40 text-amber-500',
    low: 'border-border text-muted-foreground',
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex items-start gap-2.5">
        <tone.Icon className={cn('mt-0.5 size-5 shrink-0', tone.cls)} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className={cn('text-sm font-semibold', tone.cls)}>{t(`verdict.${analysis.verdict}`)}</p>
            <span className="text-xs text-muted-foreground">
              {t('score', { score: analysis.score })}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border">
            <div className={cn('h-full rounded-full', tone.bar)} style={{ width: `${analysis.score}%` }} />
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          aria-label={t('close')}
          title={t('close')}
        >
          <X className="size-4" />
        </button>
      </div>

      {analysis.summary && <p className="text-xs leading-relaxed text-foreground">{analysis.summary}</p>}

      <div
        className={cn(
          'flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-xs',
          analysis.category_ok
            ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
            : 'border-amber-500/40 text-amber-600 dark:text-amber-400',
        )}
      >
        <span className="flex-1">
          {analysis.category_ok
            ? t('categoryOk', { category: tc(`categoryLabels.${chosenCategory}`) })
            : t('categoryMismatch', {
                chosen: tc(`categoryLabels.${chosenCategory}`),
                suggested: tc(`categoryLabels.${analysis.suggested_category}`),
              })}
        </span>
        {!analysis.category_ok && !categoryLocked && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 text-[11px]"
            onClick={() => onChangeCategory(analysis.suggested_category)}
          >
            {t('switchCategory', { category: tc(`categoryLabels.${analysis.suggested_category}`) })}
          </Button>
        )}
      </div>

      {(ruleIssues.length > 0 || analysis.issues.length > 0) && (
        <div className="space-y-1.5">
          <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">{t('issues')}</Label>
          <ul className="space-y-1.5">
            {ruleIssues.map((code) => (
              <li key={code} className="flex items-start gap-2 text-xs text-foreground">
                <Badge variant="outline" className={cn('shrink-0 text-[10px]', sevCls.high)}>
                  {t('severity.rule')}
                </Badge>
                <span className="leading-relaxed">{t(`rules.${code}`)}</span>
              </li>
            ))}
            {analysis.issues.map((issue, i) => (
              <li key={i} className="flex items-start gap-2 text-xs text-foreground">
                <Badge variant="outline" className={cn('shrink-0 text-[10px]', sevCls[issue.severity])}>
                  {t(`severity.${issue.severity}`)}
                </Badge>
                <span className="leading-relaxed">{issue.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.suggestions.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">{t('suggestions')}</Label>
          <ul className="space-y-1.5">
            {analysis.suggestions.map((s, i) => (
              <li key={i} className="flex items-start gap-2 text-xs leading-relaxed text-foreground">
                <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span>{s}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-[10px] text-muted-foreground">{t('disclaimer')}</p>
    </div>
  );
}

/**
 * Shown in the template dialog when Meta refused the template: Meta's
 * exact reason, and a button that has the AI correct the template for
 * that reason. The fix only fills the form; the admin submits again.
 */
export function TemplateSubmitError({
  error,
  form,
  name,
  onApplyDraft,
  onDismiss,
}: {
  error: string;
  form: AssistFormView;
  name: string;
  onApplyDraft: (draft: TemplateDraft, category: DraftCategory) => void;
  onDismiss: () => void;
}) {
  const t = useTranslations('Settings.templates.ai');
  const [fixing, setFixing] = useState(false);
  const [fixed, setFixed] = useState<string | null>(null);
  const canFix = form.category === 'Marketing' || form.category === 'Utility';

  const runFix = async () => {
    if (!canFix) return;
    setFixing(true);
    try {
      const { draft } = await postJson<{ draft: TemplateDraft }>('/api/ai/template-fix', {
        name,
        meta_error: error,
        category: form.category,
        language: form.language,
        header_format: form.header_format,
        header_text: form.header_format === 'text' ? form.header_content : '',
        body_text: form.body_text,
        body_samples: form.body_samples,
        footer_text: form.footer_text,
        buttons: form.buttons,
      });
      onApplyDraft(draft, form.category as DraftCategory);
      setFixed(draft.fix_summary || t('fixDone'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      toast.error(msg === RATE_LIMITED ? t('rateLimited') : msg || t('fixFailed'));
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
      <div className="flex items-start gap-2">
        <XCircle className="mt-0.5 size-4 shrink-0 text-red-500" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs font-semibold text-red-500">{t('metaRejected')}</p>
          <p className="break-words text-xs leading-relaxed text-foreground">{error}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          aria-label={t('close')}
          title={t('close')}
        >
          <X className="size-4" />
        </button>
      </div>
      {fixed ? (
        <p className="flex items-start gap-1.5 text-xs leading-relaxed text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {fixed} {t('fixReview')}
          </span>
        </p>
      ) : (
        canFix && (
          <div className="flex justify-end">
            <Button type="button" size="sm" onClick={runFix} disabled={fixing} className="gap-1.5">
              {fixing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
              {fixing ? t('fixing') : t('fixButton')}
            </Button>
          </div>
        )
      )}
    </div>
  );
}
