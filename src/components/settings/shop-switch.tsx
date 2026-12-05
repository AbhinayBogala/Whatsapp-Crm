'use client';

import { useState } from 'react';
import { Store } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';

/**
 * Turn the shop on or off for this account. Not every business sells
 * products: off hides Products and Orders, and turns the WhatsApp cart
 * and shop icon off too.
 */
export function ShopSwitch() {
  const t = useTranslations('Payments.shop');
  const { account, accountId, canEditSettings, refreshProfile } = useAuth();
  const [saving, setSaving] = useState(false);
  const on = account?.shop_enabled !== false;

  async function toggle(next: boolean) {
    if (!accountId) return;
    setSaving(true);
    try {
      const res = await fetch('/api/account/shop', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('failed'));
        return;
      }
      await refreshProfile();
      toast.success(next ? t('turnedOn') : t('turnedOff'));
      if (data.whatsapp === 'failed') {
        toast.warning(t('whatsappFailed', { reason: String(data.whatsappError ?? '') }), { duration: 12_000 });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="flex items-center justify-between gap-4 p-4">
      <span className="flex min-w-0 items-start gap-3">
        <Store className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <span className="min-w-0">
          <span className="block text-sm font-medium">{t('title')}</span>
          <span className="block text-xs text-muted-foreground">{on ? t('hintOn') : t('hintOff')}</span>
        </span>
      </span>
      <Switch
        checked={on}
        onCheckedChange={(v) => void toggle(!!v)}
        disabled={saving || !canEditSettings || !accountId}
        aria-label={t('title')}
      />
    </Card>
  );
}
