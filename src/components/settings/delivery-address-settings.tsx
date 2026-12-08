'use client';

import { useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, FileSpreadsheet, Loader2, MapPin, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { formatDistanceToNowStrict } from 'date-fns';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

/**
 * Settings → Payments: ask for the delivery address before the bill,
 * and the optional Google Sheets copy of orders. The two fields are
 * saved with the page's Save button; Test and "Send all orders" act at
 * once.
 */
export function DeliveryAddressSettings({
  askAddress,
  onAskAddress,
  sheetsUrl,
  onSheetsUrl,
  savedSheetsUrl,
  lastSyncAt,
  lastError,
  script,
  ready,
}: {
  askAddress: boolean;
  onAskAddress: (v: boolean) => void;
  sheetsUrl: string;
  onSheetsUrl: (v: string) => void;
  /** The link as last saved; "Send all orders" uses it. */
  savedSheetsUrl: string;
  lastSyncAt: string | null;
  lastError: string | null;
  script: string;
  /** False until migration 084 is applied. */
  ready: boolean;
}) {
  const t = useTranslations('Payments.address');
  const [busy, setBusy] = useState<'test' | 'sync' | null>(null);
  const [showScript, setShowScript] = useState(false);

  async function call(action: 'test' | 'sync_all') {
    setBusy(action === 'test' ? 'test' : 'sync');
    try {
      const res = await fetch('/api/payments/sheets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(action === 'test' ? { url: sheetsUrl.trim() } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('sheetsFailed'));
        return;
      }
      toast.success(action === 'test' ? t('testOk') : t('syncedAll', { count: data.sent ?? 0 }));
    } catch {
      toast.error(t('sheetsFailed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <MapPin className="h-4 w-4 text-primary" />
          {t('title')}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{t('description')}</p>
      </div>

      {!ready && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          {t('needsMigration')}
        </p>
      )}

      <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <span>
          <span className="block text-sm">{t('ask')}</span>
          <span className="block text-xs text-muted-foreground">{t('askHint')}</span>
        </span>
        <Switch checked={askAddress} onCheckedChange={(v) => onAskAddress(!!v)} disabled={!ready} />
      </label>

      <ol className="list-decimal space-y-1 rounded-lg bg-muted/40 px-8 py-3 text-xs text-muted-foreground">
        <li>{t('flow1')}</li>
        <li>{t('flow2')}</li>
        <li>{t('flow3')}</li>
        <li>{t('flow4')}</li>
      </ol>

      <div className="space-y-3 border-t border-border pt-4">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-semibold">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            {t('sheetsTitle')}
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{t('optional')}</span>
          </h4>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('sheetsHint')}</p>
        </div>

        <ol className="list-decimal space-y-1.5 px-5 text-xs text-muted-foreground">
          <li>
            {t('step1')}{' '}
            <a
              href="https://sheets.new"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
            >
              sheets.new <ExternalLink className="h-3 w-3" />
            </a>
          </li>
          <li>{t('step2')}</li>
          <li>
            {t('step3')}{' '}
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              onClick={() => {
                void navigator.clipboard.writeText(script).then(() => toast.success(t('scriptCopied')));
              }}
            >
              <Copy className="h-3 w-3" />
              {t('copyScript')}
            </button>{' '}
            <button type="button" className="text-muted-foreground underline" onClick={() => setShowScript((v) => !v)}>
              {showScript ? t('hideScript') : t('showScript')}
            </button>
          </li>
          <li>{t('step4')}</li>
          <li>{t('step5')}</li>
        </ol>
        {showScript && (
          <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-muted/50 p-3 text-[11px] leading-relaxed">{script}</pre>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={sheetsUrl}
            onChange={(e) => onSheetsUrl(e.target.value)}
            placeholder="https://script.google.com/macros/s/…/exec"
            disabled={!ready}
            className="font-mono text-xs"
          />
          <Button
            variant="outline"
            onClick={() => void call('test')}
            disabled={!ready || !sheetsUrl.trim() || busy !== null}
          >
            {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
            {t('test')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('saveNote')}</p>

        {savedSheetsUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs">
            <span className={lastError ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}>
              {lastError
                ? t('lastError', { error: lastError })
                : lastSyncAt
                  ? t('lastSync', { when: formatDistanceToNowStrict(new Date(lastSyncAt), { addSuffix: true }) })
                  : t('notSyncedYet')}
            </span>
            <Button size="xs" variant="outline" onClick={() => void call('sync_all')} disabled={busy !== null}>
              {busy === 'sync' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              {t('syncAll')}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('dbNote')}</p>
      </div>
    </Card>
  );
}
