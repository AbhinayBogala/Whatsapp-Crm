'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  Phone,
  RefreshCw,
  Wallet,
} from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import { BarChart } from '@/components/tremor/bar-chart';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { cn } from '@/lib/utils';
import {
  currentMonth,
  recentMonths,
  type CategorySpend,
  type MessagingSummary,
  type PhoneNumberInfo,
  type PricingSummary,
  type TemplateUsage,
  type WabaInfo,
} from '@/lib/whatsapp/billing';

type Part<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

interface BillingResponse {
  connected: boolean;
  billingUrl: string;
  month?: string;
  current?: boolean;
  waba?: Part<WabaInfo>;
  phoneNumbers?: Part<PhoneNumberInfo[]>;
  pricing?: Part<PricingSummary>;
  messaging?: Part<MessagingSummary>;
  templates?: Part<{ rows: TemplateUsage[]; partial: boolean; tracked: number }>;
  error?: string;
}

/** Months Meta keeps pricing analytics for (one year). */
const MONTHS_SHOWN = 12;

export function BillingUsage() {
  const t = useTranslations('Settings.billing');
  const format = useFormatter();
  const [month, setMonth] = useState(() => currentMonth());
  const [data, setData] = useState<BillingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (m: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/whatsapp/billing?month=${encodeURIComponent(m)}`, {
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => null)) as BillingResponse | null;
      if (!res.ok || !json) throw new Error(json?.error ?? t('loadFailed'));
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load(month);
  }, [load, month]);

  const months = useMemo(() => recentMonths(MONTHS_SHOWN), []);
  const currency = data?.waba?.data?.currency ?? null;

  const money = useCallback(
    (v: number, precise = false) =>
      currency
        ? format.number(v, {
            style: 'currency',
            currency,
            minimumFractionDigits: 2,
            maximumFractionDigits: precise ? 4 : 2,
          })
        : format.number(v, { minimumFractionDigits: 2, maximumFractionDigits: precise ? 4 : 2 }),
    [currency, format],
  );

  const monthLabel = (m: string) => {
    const [y, mo] = m.split('-').map(Number);
    return format.dateTime(new Date(Date.UTC(y, mo - 1, 1)), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  };

  const billingUrl = data?.billingUrl ?? 'https://business.facebook.com/billing_hub/';

  return (
    <div>
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              aria-label={t('month')}
              className="h-8 rounded-md border border-border bg-card px-2 text-sm text-foreground"
            >
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load(month)}
              disabled={loading}
              aria-label={t('refresh')}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              <span className="hidden sm:inline">{t('refresh')}</span>
            </Button>
            <a
              href={billingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('openMetaBilling')}
            </a>
          </div>
        }
      />

      {loading && !data ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <Notice tone="error">{error}</Notice>
      ) : data && !data.connected ? (
        <Notice tone="info">{t('notConnected')}</Notice>
      ) : data ? (
        <div className={cn('space-y-5', loading && 'opacity-60 transition-opacity')}>
          <Summary data={data} money={money} />
          <BalanceAndPayment data={data} billingUrl={billingUrl} />
          <SpendCard part={data.pricing} money={money} current={!!data.current} />
          <TemplatesCard
            part={data.templates}
            money={money}
            onEnabled={() => void load(month)}
          />
          <InsightsCard part={data.messaging} />
          <AccountsCard waba={data.waba} phones={data.phoneNumbers} />
          <p className="text-xs text-muted-foreground">{t('approxNote')}</p>
        </div>
      ) : null}
    </div>
  );
}

type Money = (v: number, precise?: boolean) => string;

// ------------------------------------------------------------
// Pieces
// ------------------------------------------------------------

function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'info' | 'warn'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm',
        tone === 'error' && 'border-red-500/30 bg-red-500/5 text-red-500',
        tone === 'warn' && 'border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-300',
        tone === 'info' && 'border-border bg-muted/40 text-muted-foreground',
      )}
    >
      {tone !== 'info' && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5 sm:p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-lg font-semibold tabular-nums text-foreground sm:text-xl">
        {value}
      </p>
      {hint ? <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Summary({ data, money }: { data: BillingResponse; money: Money }) {
  const t = useTranslations('Settings.billing');
  const format = useFormatter();
  const p = data.pricing?.data;
  const m = data.messaging?.data;
  const deliveredRate = m && m.sent > 0 ? Math.round((m.delivered / m.sent) * 100) : null;
  const dash = '—';
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat
        label={data.current ? t('runningBill') : t('monthBill')}
        value={p ? (p.costAvailable ? money(p.totalCost) : t('costHidden')) : dash}
        hint={data.waba?.data?.currency ?? undefined}
      />
      <Stat
        label={t('paidMessages')}
        value={p ? format.number(p.paidVolume) : dash}
      />
      <Stat
        label={t('freeMessages')}
        value={p ? format.number(p.freeVolume) : dash}
      />
      <Stat
        label={t('delivered')}
        value={deliveredRate === null ? dash : `${deliveredRate}%`}
        hint={m ? t('ofSent', { sent: format.number(m.sent) }) : undefined}
      />
    </div>
  );
}

function BalanceAndPayment({ data, billingUrl }: { data: BillingResponse; billingUrl: string }) {
  const t = useTranslations('Settings.billing');
  const has = data.waba?.data?.hasPaymentMethod;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Wallet className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">{t('balanceTitle')}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('balanceBody')}</p>
          <a
            href={billingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:opacity-80"
          >
            {t('openMetaBilling')} <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
      <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4">
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
            has === true && 'bg-emerald-500/10 text-emerald-500',
            has === false && 'bg-red-500/10 text-red-500',
            has == null && 'bg-muted text-muted-foreground',
          )}
        >
          <CreditCard className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">{t('paymentTitle')}</p>
          {data.waba?.error ? (
            <p className="mt-0.5 text-xs text-red-500">{data.waba.error}</p>
          ) : has === true ? (
            <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t('paymentAttached')}
            </p>
          ) : has === false ? (
            <p className="mt-0.5 text-xs text-red-500">{t('paymentMissing')}</p>
          ) : (
            <p className="mt-0.5 text-xs text-muted-foreground">{t('paymentUnknown')}</p>
          )}
          <p className="mt-1 text-[11px] text-muted-foreground">{t('paymentDetailsHidden')}</p>
        </div>
      </div>
    </div>
  );
}

function useCategoryLabel() {
  const t = useTranslations('Settings.billing.categories');
  return (c: string) =>
    t.has(c)
      ? t(c)
      : c
          .toLowerCase()
          .split('_')
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
}

function SpendCard({
  part,
  money,
  current,
}: {
  part?: Part<PricingSummary>;
  money: Money;
  current: boolean;
}) {
  const t = useTranslations('Settings.billing');
  const format = useFormatter();
  const label = useCategoryLabel();
  const p = part?.data;
  const costLabel = t('cost');
  const chart = useMemo(
    () =>
      (p?.daily ?? []).map((d) => ({
        label: String(Number(d.date.slice(8, 10))),
        [costLabel]: d.cost,
      })),
    [p, costLabel],
  );

  return (
    <Section title={t('spendTitle')} description={current ? t('spendDescCurrent') : t('spendDesc')}>
      {part?.error ? (
        <Notice tone="error">{part.error}</Notice>
      ) : !p || p.totalVolume === 0 ? (
        <Notice tone="info">{t('noSpend')}</Notice>
      ) : (
        <div className="space-y-5">
          {!p.costAvailable && <Notice tone="warn">{t('costHiddenBody')}</Notice>}
          <ul className="divide-y divide-border rounded-lg border border-border">
            {p.byCategory.map((c: CategorySpend) => (
              <li key={c.category} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">{label(c.category)}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('categoryVolume', {
                      paid: format.number(c.paidVolume),
                      free: format.number(c.volume - c.paidVolume),
                    })}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-semibold tabular-nums text-foreground">
                    {p.costAvailable ? money(c.cost) : '—'}
                  </p>
                  {c.costPerPaid !== null && (
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      {t('perMessage', { price: money(c.costPerPaid, true) })}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {p.costAvailable && (
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t('dailySpend')}</p>
              <BarChart
                className="h-48"
                data={chart}
                index="label"
                categories={[costLabel]}
                colors={['violet']}
                showLegend={false}
                yAxisWidth={56}
                valueFormatter={(v) => money(v)}
              />
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function TemplatesCard({
  part,
  money,
  onEnabled,
}: {
  part?: Part<{ rows: TemplateUsage[]; partial: boolean; tracked: number }>;
  money: Money;
  onEnabled: () => void;
}) {
  const t = useTranslations('Settings.billing');
  const format = useFormatter();
  const label = useCategoryLabel();
  const [confirming, setConfirming] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);

  const enable = async () => {
    setEnabling(true);
    setEnableError(null);
    try {
      const res = await fetch('/api/whatsapp/billing/insights', { method: 'POST' });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(json?.error ?? t('enableFailed'));
      setConfirming(false);
      onEnabled();
    } catch (err) {
      setEnableError(err instanceof Error ? err.message : t('enableFailed'));
    } finally {
      setEnabling(false);
    }
  };

  const rows = part?.data?.rows ?? [];
  // Meta sometimes reports a template's cost before its counts.
  const countsPending = (r: TemplateUsage) =>
    r.sent === 0 && r.delivered === 0 && (r.amountSpent ?? 0) > 0;
  const count = (r: TemplateUsage, v: number) => (countsPending(r) ? '—' : format.number(v));

  return (
    <Section title={t('templatesTitle')} description={t('templatesDesc')}>
      {part?.error ? (
        <div className="space-y-3">
          <Notice tone="warn">
            <p>{t('insightsOff')}</p>
            <p className="mt-1 text-xs opacity-80">{part.error}</p>
          </Notice>
          {!confirming ? (
            <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
              {t('enableInsights')}
            </Button>
          ) : (
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
              <p className="text-foreground">{t('enableConfirm')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void enable()} disabled={enabling}>
                  {enabling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('enableYes')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirming(false)}
                  disabled={enabling}
                >
                  {t('cancel')}
                </Button>
              </div>
              {enableError && <p className="mt-2 text-xs text-red-500">{enableError}</p>}
            </div>
          )}
        </div>
      ) : part?.data && part.data.tracked === 0 ? (
        <Notice tone="info">{t('noTemplates')}</Notice>
      ) : rows.length === 0 ? (
        <Notice tone="info">{t('noTemplateUse')}</Notice>
      ) : (
        <div className="space-y-2">
          {part?.data?.partial && <Notice tone="info">{t('templatesPartial')}</Notice>}
          {/* Phones: one card per template. */}
          <ul className="divide-y divide-border rounded-lg border border-border md:hidden">
            {rows.map((r) => (
              <li key={r.templateId} className="px-3 py-2.5 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{r.name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {[r.category ? label(r.category.toUpperCase()) : null, r.language]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <p className="shrink-0 font-semibold tabular-nums text-foreground">
                    {r.amountSpent === null ? '—' : money(r.amountSpent)}
                  </p>
                </div>
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  {countsPending(r)
                    ? t('countsPending')
                    : t('templateLine', {
                        sent: format.number(r.sent),
                        delivered: format.number(r.delivered),
                        read: format.number(r.read),
                        clicked: format.number(r.clicked),
                      })}
                </p>
                {r.costPerDelivered !== null && (
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {t('perDelivered', { price: money(r.costPerDelivered, true) })}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t('colTemplate')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colSent')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colDelivered')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colRead')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colClicked')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colPerDelivered')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('colSpent')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.templateId}>
                    <td className="max-w-[240px] px-3 py-2">
                      <p className="truncate font-medium text-foreground">{r.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {[r.category ? label(r.category.toUpperCase()) : null, r.language]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {countsPending(r) && (
                        <p className="text-[11px] text-amber-600 dark:text-amber-300">
                          {t('countsPending')}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{count(r, r.sent)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{count(r, r.delivered)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{count(r, r.read)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{count(r, r.clicked)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {r.costPerDelivered === null ? '—' : money(r.costPerDelivered, true)}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">
                      {r.amountSpent === null ? '—' : money(r.amountSpent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Section>
  );
}

function InsightsCard({ part }: { part?: Part<MessagingSummary> }) {
  const t = useTranslations('Settings.billing');
  const format = useFormatter();
  const m = part?.data;
  const sentLabel = t('colSent');
  const deliveredLabel = t('colDelivered');
  const chart = useMemo(
    () =>
      (m?.daily ?? []).map((d) => ({
        label: String(Number(d.date.slice(8, 10))),
        [sentLabel]: d.sent,
        [deliveredLabel]: d.delivered,
      })),
    [m, sentLabel, deliveredLabel],
  );
  return (
    <Section title={t('insightsTitle')} description={t('insightsDesc')}>
      {part?.error ? (
        <Notice tone="error">{part.error}</Notice>
      ) : !m || m.sent === 0 ? (
        <Notice tone="info">{t('noMessages')}</Notice>
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">{sentLabel}</dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">
                {format.number(m.sent)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{deliveredLabel}</dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">
                {format.number(m.delivered)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('notDelivered')}</dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">
                {format.number(Math.max(0, m.sent - m.delivered))}
              </dd>
            </div>
          </dl>
          <BarChart
            className="h-48"
            data={chart}
            index="label"
            categories={[sentLabel, deliveredLabel]}
            colors={['teal', 'violet']}
            yAxisWidth={40}
            valueFormatter={(v) => format.number(v)}
          />
        </div>
      )}
    </Section>
  );
}

function qualityClass(q: string | null) {
  switch ((q ?? '').toUpperCase()) {
    case 'GREEN':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    case 'YELLOW':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300';
    case 'RED':
      return 'border-red-500/30 bg-red-500/10 text-red-500';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

function AccountsCard({
  waba,
  phones,
}: {
  waba?: Part<WabaInfo>;
  phones?: Part<PhoneNumberInfo[]>;
}) {
  const t = useTranslations('Settings.billing');
  const w = waba?.data;

  const limitLabel = (raw: string | null) => {
    if (!raw) return '—';
    const v = raw.toUpperCase().replace(/^TIER_/, '');
    if (v === 'UNLIMITED') return t('limitUnlimited');
    return t('limitPerDay', { count: v });
  };
  const qualityLabel = (q: string | null) => {
    const k = (q ?? 'UNKNOWN').toUpperCase();
    return ['GREEN', 'YELLOW', 'RED'].includes(k) ? t(`quality.${k}`) : t('quality.UNKNOWN');
  };
  const pretty = (s: string | null) =>
    s
      ? s
          .toLowerCase()
          .split('_')
          .map((x) => x.charAt(0).toUpperCase() + x.slice(1))
          .join(' ')
      : '—';

  return (
    <Section title={t('accountsTitle')} description={t('accountsDesc')}>
      {waba?.error ? (
        <Notice tone="error">{waba.error}</Notice>
      ) : w ? (
        <dl className="mb-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Row label={t('accountName')} value={w.name ?? '—'} />
          <Row label={t('accountId')} value={<span className="font-mono text-xs">{w.id}</span>} />
          <Row label={t('currency')} value={w.currency ?? '—'} />
          <Row label={t('verification')} value={pretty(w.businessVerificationStatus)} />
          <Row label={t('review')} value={pretty(w.accountReviewStatus)} />
        </dl>
      ) : null}

      {phones?.error ? (
        <Notice tone="error">{phones.error}</Notice>
      ) : (phones?.data ?? []).length === 0 ? (
        <Notice tone="info">{t('noNumbers')}</Notice>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {(phones?.data ?? []).map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-3 text-sm">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Phone className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">
                  {p.verifiedName ?? p.displayPhoneNumber ?? p.id}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {[p.displayPhoneNumber, pretty(p.status)].filter((x) => x && x !== '—').join(' · ')}
                </p>
              </div>
              <div className="flex w-full flex-wrap items-center gap-1.5 pl-11 sm:w-auto sm:pl-0">
                <span
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-[11px] font-medium',
                    qualityClass(p.qualityRating),
                  )}
                >
                  {qualityLabel(p.qualityRating)}
                </span>
                <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  {limitLabel(p.messagingLimit)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <Lock className="h-3 w-3" />
        {t('readOnly')}
      </p>
    </Section>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 sm:block sm:border-0 sm:py-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right text-foreground sm:text-left">{value}</dd>
    </div>
  );
}
