'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, TicketPercent, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatMoney } from '@/lib/commerce/catalog';
import type { DiscountCode } from '@/lib/payments/rules';
import { cn } from '@/lib/utils';

type CodeRow = DiscountCode & { uses: number; given: number };

interface FormState {
  code: string;
  kind: 'percent' | 'amount';
  value: string;
  min_order: string;
  max_discount: string;
  expires_at: string;
  usage_limit: string;
  once_per_customer: boolean;
  active: boolean;
}

const EMPTY: FormState = {
  code: '',
  kind: 'percent',
  value: '',
  min_order: '',
  max_discount: '',
  expires_at: '',
  usage_limit: '',
  once_per_customer: false,
  active: true,
};

/** A date for <input type="date">, in local time. */
function toDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Settings → Payments → Discount codes. Customers type a code in the
 * note they send with their cart (or in a message just after it), and
 * the bill comes with the discount taken off.
 */
export function DiscountCodesSettings({ currency }: { currency: string }) {
  const t = useTranslations('Payments.discounts');
  const [codes, setCodes] = useState<CodeRow[] | null>(null);
  const [ready, setReady] = useState(true);
  const [editing, setEditing] = useState<CodeRow | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // When the list was loaded: codes past their end date show as expired.
  const [loadedAt, setLoadedAt] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch('/api/payments/discounts');
    const data = await res.json().catch(() => ({}));
    setReady(data.ready !== false);
    setCodes(res.ok ? (data.codes ?? []) : []);
    setLoadedAt(Date.now());
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(id);
  }, [load]);

  async function toggle(c: CodeRow, active: boolean) {
    setBusy(c.id);
    setCodes((list) => list?.map((x) => (x.id === c.id ? { ...x, active } : x)) ?? null);
    const res = await fetch(`/api/payments/discounts/${c.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    });
    setBusy(null);
    if (!res.ok) {
      toast.error(t('saveFailed'));
      void load();
    }
  }

  async function remove(c: CodeRow) {
    if (!window.confirm(t('deleteConfirm', { code: c.code }))) return;
    setBusy(c.id);
    const res = await fetch(`/api/payments/discounts/${c.id}`, { method: 'DELETE' });
    setBusy(null);
    if (!res.ok) {
      toast.error(t('deleteFailed'));
      return;
    }
    toast.success(t('deleted', { code: c.code }));
    void load();
  }

  function describe(c: CodeRow): string {
    const off = c.kind === 'percent' ? `${c.value}%` : formatMoney(c.value, currency);
    const parts = [t('off', { amount: off })];
    if (c.kind === 'percent' && c.max_discount) parts.push(t('upTo', { amount: formatMoney(c.max_discount, currency) }));
    if (c.min_order) parts.push(t('minOrder', { amount: formatMoney(c.min_order, currency) }));
    if (c.expires_at) parts.push(t('until', { date: new Date(c.expires_at).toLocaleDateString() }));
    if (c.usage_limit) parts.push(t('limit', { count: c.usage_limit }));
    if (c.once_per_customer) parts.push(t('oncePerCustomer'));
    return parts.join(' · ');
  }

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <TicketPercent className="h-4 w-4 text-primary" />
            {t('title')}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('description')}</p>
        </div>
        <Button size="sm" onClick={() => setEditing('new')} disabled={!ready}>
          <Plus className="h-4 w-4" />
          {t('add')}
        </Button>
      </div>

      {!ready && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t('needsMigration')}
        </p>
      )}

      {codes === null ? (
        <div className="h-14 animate-pulse rounded-lg bg-muted" />
      ) : codes.length === 0 ? (
        ready && <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {codes.map((c) => {
            const expired = !!c.expires_at && new Date(c.expires_at).getTime() < loadedAt;
            const usedUp = c.usage_limit != null && c.uses >= c.usage_limit;
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className={cn('font-mono text-sm font-semibold', !c.active && 'text-muted-foreground line-through')}>{c.code}</span>
                    {expired && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t('expired')}</span>}
                    {usedUp && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t('usedUp')}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">{describe(c)}</p>
                  <p className="text-xs text-muted-foreground">{t('stats', { uses: c.uses, given: formatMoney(c.given, currency) })}</p>
                </div>
                <Switch checked={c.active} disabled={busy === c.id} onCheckedChange={(v) => void toggle(c, !!v)} aria-label={t('active')} />
                <Button size="icon" variant="ghost" onClick={() => setEditing(c)} aria-label={t('edit')}>
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" onClick={() => void remove(c)} disabled={busy === c.id} aria-label={t('delete')}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">{t('howItWorks')}</p>

      {editing && (
        <CodeDialog
          code={editing === 'new' ? null : editing}
          currency={currency}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </Card>
  );
}

function CodeDialog({
  code,
  currency,
  onClose,
  onSaved,
}: {
  code: CodeRow | null;
  currency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('Payments.discounts');
  const [form, setForm] = useState<FormState>(() =>
    code
      ? {
          code: code.code,
          kind: code.kind,
          value: String(code.value),
          min_order: code.min_order != null ? String(code.min_order) : '',
          max_discount: code.max_discount != null ? String(code.max_discount) : '',
          expires_at: toDateInput(code.expires_at),
          usage_limit: code.usage_limit != null ? String(code.usage_limit) : '',
          once_per_customer: code.once_per_customer,
          active: code.active,
        }
      : EMPTY,
  );
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setSaving(true);
    try {
      // The end date runs to the end of that day, in the team's time zone.
      const expires = form.expires_at ? new Date(`${form.expires_at}T23:59:59`).toISOString() : '';
      const res = await fetch(code ? `/api/payments/discounts/${code.id}` : '/api/payments/discounts', {
        method: code ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, expires_at: expires }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('saveFailed'));
        return;
      }
      toast.success(code ? t('updated') : t('created', { code: form.code.toUpperCase() }));
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="border-border sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{code ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('dialogHint')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t('code')}</span>
            <Input
              value={form.code}
              onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30))}
              placeholder="DIWALI10"
              className="font-mono uppercase"
              autoFocus
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(['percent', 'amount'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => set('kind', k)}
                className={cn(
                  'rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
                  form.kind === k ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border hover:bg-muted/50',
                )}
              >
                {k === 'percent' ? t('percent') : t('amount', { currency })}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-sm font-medium">{form.kind === 'percent' ? t('valuePercent') : t('valueAmount', { currency })}</span>
              <Input value={form.value} onChange={(e) => set('value', e.target.value)} inputMode="decimal" placeholder={form.kind === 'percent' ? '10' : '100'} />
            </label>
            {form.kind === 'percent' ? (
              <label className="block space-y-1">
                <span className="text-sm font-medium">{t('maxDiscount', { currency })}</span>
                <Input value={form.max_discount} onChange={(e) => set('max_discount', e.target.value)} inputMode="decimal" placeholder={t('optional')} />
              </label>
            ) : (
              <span />
            )}
            <label className="block space-y-1">
              <span className="text-sm font-medium">{t('minOrderLabel', { currency })}</span>
              <Input value={form.min_order} onChange={(e) => set('min_order', e.target.value)} inputMode="decimal" placeholder={t('optional')} />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-medium">{t('usageLimit')}</span>
              <Input value={form.usage_limit} onChange={(e) => set('usage_limit', e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder={t('unlimited')} />
            </label>
            <label className="col-span-2 block space-y-1">
              <span className="text-sm font-medium">{t('endsOn')}</span>
              <Input type="date" value={form.expires_at} onChange={(e) => set('expires_at', e.target.value)} />
            </label>
          </div>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
            <span>{t('oncePerCustomerLabel')}</span>
            <Switch checked={form.once_per_customer} onCheckedChange={(v) => set('once_per_customer', !!v)} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button onClick={() => void save()} disabled={saving || !form.code || !form.value}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
