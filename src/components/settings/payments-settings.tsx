'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Link2,
  Percent,
  Loader2,
  PlugZap,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Switch } from '@/components/ui/switch';
import { useCan } from '@/hooks/use-can';
import { cn } from '@/lib/utils';
import type { GstMode, MessageKey } from '@/lib/payments/rules';
import { DeliveryAddressSettings } from './delivery-address-settings';
import { DiscountCodesSettings } from './discount-codes-settings';
import { GstRateSelect } from './gst-rate-select';
import { OrderMessagesEditor } from './order-messages-editor';
import { SettingsPanelHead } from './settings-panel-head';
import { ShopSwitch } from './shop-switch';

type Provider = 'none' | 'razorpay' | 'cashfree' | 'stripe' | 'upi' | 'custom_link';

interface Settings {
  provider: Provider;
  configured: boolean;
  mode?: 'test' | 'live';
  key_id?: string | null;
  has_secret?: boolean;
  has_webhook_secret?: boolean;
  upi_id?: string | null;
  payee_name?: string | null;
  custom_link?: string | null;
  currency?: string;
  link_expiry_hours?: number;
  reminders_enabled?: boolean;
  reminder_1_hours?: number;
  reminder_2_hours?: number;
  stop_on_reply?: boolean;
  confirm_on_paid?: boolean;
  template_language?: string;
  verified_at?: string | null;
  last_webhook_at?: string | null;
  webhook_url?: string;
  message_texts?: Partial<Record<MessageKey, string>>;
  auto_bill_on_order?: boolean;
  /** False until migration 069 is applied. */
  messages_ready?: boolean;
  /** Delivery charge on new orders (migration 071). */
  delivery_fee?: number | string;
  /** Orders whose items reach this ship free; blank = never. */
  free_delivery_above?: number | string | null;
  /** False until migration 071 is applied. */
  delivery_ready?: boolean;
  /** GST (migration 072): how it is charged, the default rate, the GSTIN. */
  gst_mode?: GstMode;
  gst_default_rate?: number | string;
  gstin?: string;
  /** False until migration 072 is applied. */
  gst_ready?: boolean;
  /** Delivery address + Google Sheets (migration 084). */
  ask_address?: boolean;
  address_ready?: boolean;
  sheets_webhook_url?: string;
  sheets_last_sync_at?: string | null;
  sheets_last_error?: string | null;
  sheets_script?: string;
}

interface TemplateStatus {
  key: string;
  name: string;
  body: string;
  status: string | null;
  rejection_reason: string | null;
}

const PROVIDERS: { id: Provider; icon: typeof CreditCard; gateway: boolean }[] = [
  { id: 'razorpay', icon: CreditCard, gateway: true },
  { id: 'cashfree', icon: CreditCard, gateway: true },
  { id: 'stripe', icon: CreditCard, gateway: true },
  { id: 'upi', icon: QrCode, gateway: false },
  { id: 'custom_link', icon: Link2, gateway: false },
  { id: 'none', icon: PlugZap, gateway: false },
];

/** Where each gateway's keys and webhooks live, and the events to tick. */
const GATEWAY_HELP: Record<'razorpay' | 'cashfree' | 'stripe', { keys: string; webhooks: string; events: string[] }> = {
  razorpay: {
    keys: 'https://dashboard.razorpay.com/app/website-app-settings/api-keys',
    webhooks: 'https://dashboard.razorpay.com/app/webhooks',
    events: ['payment_link.paid', 'payment_link.expired', 'payment_link.cancelled'],
  },
  cashfree: {
    keys: 'https://merchant.cashfree.com/merchants/pg/developers/api-keys',
    webhooks: 'https://merchant.cashfree.com/merchants/pg/developers/webhooks',
    events: ['Payment Links → PAYMENT_LINK_EVENT'],
  },
  stripe: {
    keys: 'https://dashboard.stripe.com/apikeys',
    webhooks: 'https://dashboard.stripe.com/webhooks',
    events: [
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
      'checkout.session.expired',
    ],
  },
};

const isGateway = (p: Provider): p is 'razorpay' | 'cashfree' | 'stripe' =>
  p === 'razorpay' || p === 'cashfree' || p === 'stripe';

export function PaymentsSettings() {
  const t = useTranslations('Payments');
  const canEdit = useCan('edit-settings');
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [secrets, setSecrets] = useState({ key_secret: '', webhook_secret: '' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [templates, setTemplates] = useState<TemplateStatus[] | null>(null);
  const [creatingTemplates, setCreatingTemplates] = useState(false);

  const loadTemplates = useCallback(async () => {
    const res = await fetch('/api/payments/templates');
    if (res.ok) setTemplates(((await res.json()) as { templates: TemplateStatus[] }).templates);
  }, []);

  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;
    void (async () => {
      const res = await fetch('/api/payments/settings');
      const data = await res.json().catch(() => ({}));
      if (cancelled) return;
      if (!res.ok) {
        setLoadError(data.error || t('loadFailed'));
        return;
      }
      setSaved(data as Settings);
      setForm(data as Settings);
      void loadTemplates();
    })();
    return () => {
      cancelled = true;
    };
  }, [canEdit, loadTemplates, t]);

  if (!canEdit) {
    return (
      <div>
        <SettingsPanelHead title={t('title')} description={t('description')} />
        <Card className="mt-4 p-5 text-sm text-muted-foreground">{t('adminOnly')}</Card>
      </div>
    );
  }

  if (loadError) {
    return (
      <div>
        <SettingsPanelHead title={t('title')} description={t('description')} />
        <Card className="mt-4 p-5 text-sm text-red-500">{loadError}</Card>
      </div>
    );
  }

  if (!form || !saved) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const provider = form.provider;
  const sameProvider = saved.provider === provider;

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      const res = await fetch('/api/payments/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // Before migration 069 the messages can't be saved; leave them out.
        body: JSON.stringify({
          ...form,
          ...secrets,
          ...(form.messages_ready ? {} : { message_texts: undefined, auto_bill_on_order: undefined }),
          ...(form.delivery_ready ? {} : { delivery_fee: undefined, free_delivery_above: undefined }),
          ...(form.gst_ready ? {} : { gst_mode: undefined, gst_default_rate: undefined, gstin: undefined }),
          ...(form.address_ready ? {} : { ask_address: undefined, sheets_webhook_url: undefined }),
          // Read-only values the server sends back.
          sheets_script: undefined,
          sheets_last_sync_at: undefined,
          sheets_last_error: undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('saveFailed'));
        return;
      }
      setSaved(data as Settings);
      setForm(data as Settings);
      setSecrets({ key_secret: '', webhook_secret: '' });
      toast.success(isGateway((data as Settings).provider) ? t('savedConnected') : t('saved'));
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    try {
      const res = await fetch('/api/payments/settings/test', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        toast.error(data.error || t('testFailed'));
        setSaved((s) => (s ? { ...s, verified_at: null } : s));
        return;
      }
      toast.success(t('testOk'));
      setSaved((s) => (s ? { ...s, verified_at: data.verified_at ?? s.verified_at } : s));
    } finally {
      setTesting(false);
    }
  }

  async function createTemplates() {
    setCreatingTemplates(true);
    try {
      const res = await fetch('/api/payments/templates', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('templatesFailed'));
        return;
      }
      const results = (data.results ?? []) as { name: string; ok: boolean; error?: string; skipped?: boolean }[];
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) toast.success(t('templatesSubmitted'));
      else failed.forEach((f) => toast.error(`${f.name}: ${f.error}`, { duration: 10_000 }));
      await loadTemplates();
    } finally {
      setCreatingTemplates(false);
    }
  }

  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success(t('copied')));
  const help = isGateway(provider) ? GATEWAY_HELP[provider] : null;
  const missingTemplates = templates?.some((tpl) => !tpl.status) ?? false;

  return (
    <div className="space-y-5">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      <ShopSwitch />

      {/* Status */}
      {saved.configured && (
        <Card className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 text-sm">
          <span className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 className={cn('h-4 w-4', saved.verified_at ? 'text-emerald-500' : 'text-amber-500')} />
            {t(`provider.${saved.provider}`)}
            {saved.verified_at ? ` · ${t('connected')}` : ` · ${t('notVerified')}`}
          </span>
          {isGateway(saved.provider) && (
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-xs font-medium',
                saved.mode === 'live' ? 'bg-emerald-500/15 text-emerald-600' : 'bg-amber-500/15 text-amber-600',
              )}
            >
              {saved.mode === 'live' ? t('live') : t('testMode')}
            </span>
          )}
          {isGateway(saved.provider) && (
            <span className="text-xs text-muted-foreground">
              {saved.last_webhook_at
                ? t('webhookWorking', { when: new Date(saved.last_webhook_at).toLocaleString() })
                : t('webhookWaiting')}
            </span>
          )}
          {isGateway(saved.provider) && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => void test()} disabled={testing}>
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              {t('test')}
            </Button>
          )}
        </Card>
      )}
      {saved.configured && isGateway(saved.provider) && saved.mode === 'test' && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t('testModeWarning')}
        </p>
      )}

      {/* 1. Method */}
      <Card className="p-5">
        <h3 className="text-sm font-semibold">{t('step1')}</h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {PROVIDERS.map(({ id, icon: Icon, gateway }) => (
            <button
              key={id}
              type="button"
              onClick={() => set('provider', id)}
              className={cn(
                'flex items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                provider === id ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'border-border hover:bg-muted/40',
              )}
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                <span className="block text-sm font-medium">{t(`provider.${id}`)}</span>
                <span className="block text-xs text-muted-foreground">
                  {gateway ? t('autoConfirm') : t(`providerHint.${id}`)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </Card>

      {/* 2. Connect */}
      {provider !== 'none' && (
        <Card className="space-y-4 p-5">
          <h3 className="text-sm font-semibold">{t('step2')}</h3>

          {help && (
            <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
              <li>
                {t('helpSignup', { gateway: t(`provider.${provider}`) })}
              </li>
              <li>
                {t('helpKeys')}{' '}
                <a href={help.keys} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
                  {t('openDashboard')} <ExternalLink className="h-3 w-3" />
                </a>
              </li>
              <li>
                {provider === 'cashfree' ? t('helpWebhookCashfree') : t('helpWebhook')}{' '}
                <a href={help.webhooks} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
                  {t('openDashboard')} <ExternalLink className="h-3 w-3" />
                </a>
              </li>
              <li>{t('helpSave')}</li>
            </ol>
          )}

          {help && saved.webhook_url && (
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs font-medium">{t('webhookUrl')}</p>
              <div className="flex gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1.5 text-xs">{saved.webhook_url}</code>
                <Button size="sm" variant="outline" onClick={() => copy(saved.webhook_url!)}>
                  <Copy className="h-3.5 w-3.5" />
                  {t('copy')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t('webhookEvents')} <span className="font-mono">{help.events.join(', ')}</span>
              </p>
            </div>
          )}

          {(provider === 'razorpay' || provider === 'cashfree') && (
            <Field label={provider === 'cashfree' ? t('appId') : t('keyId')}>
              <Input
                value={form.key_id ?? ''}
                onChange={(e) => set('key_id', e.target.value)}
                placeholder={provider === 'razorpay' ? 'rzp_test_…' : 'TEST…'}
                autoComplete="off"
              />
            </Field>
          )}
          {isGateway(provider) && (
            <Field label={provider === 'stripe' ? t('stripeSecret') : t('keySecret')} hint={sameProvider && saved.has_secret ? t('savedSecret') : undefined}>
              <PasswordInput
                value={secrets.key_secret}
                onChange={(e) => setSecrets((s) => ({ ...s, key_secret: e.target.value }))}
                placeholder={sameProvider && saved.has_secret ? '••••••••' : provider === 'stripe' ? 'sk_test_…' : ''}
                autoComplete="new-password"
              />
            </Field>
          )}
          {(provider === 'razorpay' || provider === 'stripe') && (
            <Field
              label={t('webhookSecret')}
              hint={sameProvider && saved.has_webhook_secret ? t('savedSecret') : t('webhookSecretHint')}
            >
              <PasswordInput
                value={secrets.webhook_secret}
                onChange={(e) => setSecrets((s) => ({ ...s, webhook_secret: e.target.value }))}
                placeholder={sameProvider && saved.has_webhook_secret ? '••••••••' : provider === 'stripe' ? 'whsec_…' : ''}
                autoComplete="new-password"
              />
            </Field>
          )}
          {provider === 'cashfree' && (
            <Field label={t('mode')}>
              <select
                value={form.mode ?? 'test'}
                onChange={(e) => set('mode', e.target.value as 'test' | 'live')}
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
              >
                <option value="test">{t('testMode')}</option>
                <option value="live">{t('live')}</option>
              </select>
            </Field>
          )}

          {provider === 'upi' && (
            <>
              <Field label={t('upiId')} hint={t('upiHint')}>
                <Input value={form.upi_id ?? ''} onChange={(e) => set('upi_id', e.target.value)} placeholder="yourshop@okicici" />
              </Field>
              <Field label={t('payeeName')}>
                <Input value={form.payee_name ?? ''} onChange={(e) => set('payee_name', e.target.value)} maxLength={50} />
              </Field>
            </>
          )}
          {provider === 'custom_link' && (
            <Field label={t('customLink')} hint={t('customLinkHint')}>
              <Input
                value={form.custom_link ?? ''}
                onChange={(e) => set('custom_link', e.target.value)}
                placeholder="https://pages.example.com/pay?amount={amount}&ref={order}"
              />
            </Field>
          )}
          {!isGateway(provider) && <p className="text-xs text-muted-foreground">{t('manualNote')}</p>}
        </Card>
      )}

      {/* 3. Reminders & messages */}
      <Card className="space-y-4 p-5">
        <h3 className="text-sm font-semibold">{t('step3')}</h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('currency')}>
            <Input value={form.currency ?? 'INR'} onChange={(e) => set('currency', e.target.value.toUpperCase().slice(0, 3))} />
          </Field>
          <Field label={t('linkExpiry')}>
            <Input
              type="number"
              min={1}
              max={720}
              value={form.link_expiry_hours ?? 48}
              onChange={(e) => set('link_expiry_hours', Number(e.target.value))}
            />
          </Field>
          <Field label={t('templateLanguage')}>
            <Input value={form.template_language ?? 'en_US'} onChange={(e) => set('template_language', e.target.value)} />
          </Field>
        </div>
        <Toggle label={t('remindersEnabled')} hint={t('remindersHint')} checked={form.reminders_enabled !== false} onChange={(v) => set('reminders_enabled', v)} />
        {form.reminders_enabled !== false && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('reminder1')}>
              <Input type="number" min={1} max={168} value={form.reminder_1_hours ?? 2} onChange={(e) => set('reminder_1_hours', Number(e.target.value))} />
            </Field>
            <Field label={t('reminder2')}>
              <Input type="number" min={1} max={720} value={form.reminder_2_hours ?? 24} onChange={(e) => set('reminder_2_hours', Number(e.target.value))} />
            </Field>
            <ReminderSchedule
              h1={form.reminder_1_hours ?? 2}
              h2={form.reminder_2_hours ?? 24}
              expiry={form.link_expiry_hours ?? 48}
            />
          </div>
        )}
        <Toggle label={t('stopOnReply')} hint={t('stopOnReplyHint')} checked={form.stop_on_reply !== false} onChange={(v) => set('stop_on_reply', v)} />
        <Toggle label={t('confirmOnPaid')} hint={t('confirmOnPaidHint')} checked={form.confirm_on_paid !== false} onChange={(v) => set('confirm_on_paid', v)} />
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Truck className="h-4 w-4 text-primary" />
            {t('delivery.title')}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('delivery.description')}</p>
        </div>
        {!form.delivery_ready && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {t('delivery.needsMigration')}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('delivery.fee', { currency: form.currency ?? 'INR' })} hint={t('delivery.feeHint')}>
            <Input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              disabled={!form.delivery_ready}
              value={form.delivery_fee ?? ''}
              placeholder="0"
              onChange={(e) => set('delivery_fee', e.target.value)}
            />
          </Field>
          <Field label={t('delivery.freeAbove', { currency: form.currency ?? 'INR' })} hint={t('delivery.freeAboveHint')}>
            <Input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              disabled={!form.delivery_ready}
              value={form.free_delivery_above ?? ''}
              placeholder={t('delivery.freeAbovePlaceholder')}
              onChange={(e) => set('free_delivery_above', e.target.value === '' ? null : e.target.value)}
            />
          </Field>
        </div>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Percent className="h-4 w-4 text-primary" />
            {t('gst.title')}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('gst.description')}</p>
        </div>
        {!form.gst_ready && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {t('gst.needsMigration')}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-3">
          {(['off', 'inclusive', 'exclusive'] as const).map((m) => {
            const active = (form.gst_mode ?? 'off') === m;
            return (
              <button
                key={m}
                type="button"
                disabled={!form.gst_ready}
                onClick={() => set('gst_mode', m)}
                className={cn(
                  'rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-60',
                  active ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border hover:bg-muted/50',
                )}
              >
                <span className="block text-sm font-medium">{t(`gst.mode.${m}`)}</span>
                <span className="block text-xs text-muted-foreground">{t(`gst.modeHint.${m}`)}</span>
              </button>
            );
          })}
        </div>
        {(form.gst_mode ?? 'off') !== 'off' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('gst.defaultRate')} hint={t('gst.defaultRateHint')}>
              <GstRateSelect
                disabled={!form.gst_ready}
                value={String(form.gst_default_rate ?? 18)}
                onChange={(v) => set('gst_default_rate', v)}
              />
            </Field>
            <Field label={t('gst.gstin')} hint={t('gst.gstinHint')}>
              <Input
                disabled={!form.gst_ready}
                value={form.gstin ?? ''}
                maxLength={15}
                placeholder="36ABCDE1234F1Z5"
                className="font-mono uppercase"
                onChange={(e) => set('gstin', e.target.value.toUpperCase().replace(/s/g, ''))}
              />
            </Field>
          </div>
        )}
        {(form.gst_mode ?? 'off') !== 'off' && (
          <p className="text-xs text-muted-foreground">{t('gst.example', { example: gstExample(form.gst_mode ?? 'off', Number(form.gst_default_rate ?? 18) || 0, form.currency ?? 'INR') })}</p>
        )}
      </Card>

      <DiscountCodesSettings currency={form.currency ?? 'INR'} />

      <DeliveryAddressSettings
        askAddress={form.ask_address !== false}
        onAskAddress={(v) => set('ask_address', v)}
        sheetsUrl={form.sheets_webhook_url ?? ''}
        onSheetsUrl={(v) => set('sheets_webhook_url', v)}
        savedSheetsUrl={saved.sheets_webhook_url ?? ''}
        lastSyncAt={saved.sheets_last_sync_at ?? null}
        lastError={saved.sheets_last_error ?? null}
        script={saved.sheets_script ?? ''}
        ready={form.address_ready === true}
      />

      <OrderMessagesEditor
        texts={form.message_texts ?? {}}
        onTexts={(v) => set('message_texts', v)}
        autoBill={form.auto_bill_on_order !== false}
        onAutoBill={(v) => set('auto_bill_on_order', v)}
        currency={form.currency ?? 'INR'}
        ready={form.messages_ready === true}
        manualConfirm={provider === 'upi' || provider === 'custom_link'}
      />

      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {isGateway(provider) ? t('saveAndTest') : t('save')}
        </Button>
      </div>

      {/* 4. Templates */}
      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">{t('templatesTitle')}</h3>
            <p className="mt-0.5 max-w-xl text-xs text-muted-foreground">{t('templatesHint')}</p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => void loadTemplates()} aria-label={t('refresh')}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            {missingTemplates && (
              <Button size="sm" onClick={() => void createTemplates()} disabled={creatingTemplates}>
                {creatingTemplates && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('createTemplates')}
              </Button>
            )}
          </div>
        </div>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {(templates ?? []).map((tpl) => (
            <li key={tpl.key} className="flex items-start justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="font-mono text-xs font-medium">{tpl.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{tpl.body}</p>
                {tpl.rejection_reason && <p className="mt-0.5 text-xs text-red-500">{tpl.rejection_reason}</p>}
              </div>
              <TemplateBadge status={tpl.status} />
            </li>
          ))}
          {templates === null && (
            <li className="flex justify-center p-3">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </li>
          )}
        </ul>
      </Card>
    </div>
  );
}

function TemplateBadge({ status }: { status: string | null }) {
  const t = useTranslations('Payments.templateStatus');
  const key = status ?? 'missing';
  const style =
    key === 'APPROVED'
      ? 'bg-emerald-500/15 text-emerald-600'
      : key === 'REJECTED' || key === 'DISABLED'
        ? 'bg-red-500/10 text-red-600'
        : key === 'missing'
          ? 'bg-muted text-muted-foreground'
          : 'bg-amber-500/15 text-amber-600';
  const label = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'missing'].includes(key) ? t(key) : key;
  return <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', style)}>{label}</span>;
}

/**
 * Spells out when reminders actually go, the same way the server works
 * it out (nextReminderAt): both times count from when the link is sent,
 * the second is at least an hour after the first, and none is sent in
 * the last 5 minutes before the link expires.
 */
function ReminderSchedule({ h1, h2, expiry }: { h1: number; h2: number; expiry: number }) {
  const t = useTranslations('Payments');
  const second = Math.max(h2, h1 + 1);
  const firstSkipped = h1 * 60 >= expiry * 60 - 5;
  const secondSkipped = second * 60 >= expiry * 60 - 5;
  return (
    <div className="space-y-1 text-xs text-muted-foreground sm:col-span-2">
      <p>{t('reminderSchedule', { h1, h2: second })}</p>
      {h2 <= h1 && <p className="text-amber-600 dark:text-amber-400">{t('reminderMovedUp', { h2: second })}</p>}
      {(firstSkipped || secondSkipped) && (
        <p className="text-amber-600 dark:text-amber-400">{t('reminderAfterExpiry', { expiry })}</p>
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
      <span>
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={(v) => onChange(!!v)} />
    </label>
  );
}

/** "₹1,000.00 item → ₹180.00 GST, customer pays ₹1,180.00", for the GST card. */
function gstExample(mode: GstMode, rate: number, currency: string): string {
  const fmt = (n: number) => {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency }).format(n);
    } catch {
      return n.toFixed(2);
    }
  };
  const price = 1000;
  if (mode === 'exclusive') {
    const gst = Math.round(price * rate) / 100;
    return `${fmt(price)} + ${fmt(gst)} GST (${rate}%) = ${fmt(price + gst)}`;
  }
  const gst = Math.round((price - price / (1 + rate / 100)) * 100) / 100;
  return `${fmt(price)} (incl. ${fmt(gst)} GST at ${rate}%)`;
}
