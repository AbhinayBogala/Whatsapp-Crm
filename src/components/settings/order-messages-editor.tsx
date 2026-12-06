'use client';

import { useRef, useState } from 'react';
import { MessageSquareText, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import {
  DEFAULT_MESSAGES,
  MAX_MESSAGE_LENGTH,
  MESSAGE_KEYS,
  MESSAGE_PLACEHOLDERS,
  renderMessage,
  type MessageKey,
  type MessageValues,
} from '@/lib/payments/rules';
import { cn } from '@/lib/utils';

/** A sample order for the preview. */
const SAMPLE: Omit<MessageValues, 'currency'> = {
  name: 'Priya Sharma',
  order: '#1042',
  // ₹648 of items − ₹64.80 (DIWALI10, 10%) + ₹40 delivery + ₹104.98 GST
  // at 18% on the discounted ₹583.20.
  amount: 728.18,
  discount: 64.8,
  discountCode: 'DIWALI10',
  delivery: 40,
  gst: 104.98,
  gstin: '36ABCDE1234F1Z5',
  tracking: 'https://track.example.com/AB123',
  items: [
    { product_retailer_id: 'tee', name: 'Cotton T-shirt', quantity: 2, item_price: 249.5, currency: 'INR' },
    { product_retailer_id: 'mug', name: 'Coffee mug', quantity: 1, item_price: 149, currency: 'INR' },
  ],
};

/**
 * The messages a customer gets about an order, editable by the
 * merchant, with a live WhatsApp-style preview. Blank means DevilX's
 * default wording.
 */
export function OrderMessagesEditor({
  texts,
  onTexts,
  autoBill,
  onAutoBill,
  currency,
  ready,
  manualConfirm,
}: {
  texts: Partial<Record<MessageKey, string>>;
  onTexts: (texts: Partial<Record<MessageKey, string>>) => void;
  autoBill: boolean;
  onAutoBill: (v: boolean) => void;
  currency: string;
  /** False until migration 069 is applied. */
  ready: boolean;
  manualConfirm: boolean;
}) {
  const t = useTranslations('Payments.messages');
  const [active, setActive] = useState<MessageKey>('request');
  const box = useRef<HTMLTextAreaElement>(null);

  const value = texts[active] ?? DEFAULT_MESSAGES[active];
  const edited = texts[active] !== undefined && texts[active] !== DEFAULT_MESSAGES[active];
  let preview = renderMessage(value, { ...SAMPLE, currency: currency || 'INR' });
  if (active === 'request' && manualConfirm) preview += '\n\nPlease reply here once you have paid.';

  function setValue(next: string) {
    onTexts({ ...texts, [active]: next.slice(0, MAX_MESSAGE_LENGTH) });
  }

  function insert(word: string) {
    const el = box.current;
    const token = `{${word}}`;
    if (!el) return setValue(value + token);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    setValue(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  function reset() {
    const next = { ...texts };
    delete next[active];
    onTexts(next);
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <MessageSquareText className="h-4 w-4 text-primary" />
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
          <span className="block text-sm">{t('autoBill')}</span>
          <span className="block text-xs text-muted-foreground">{t('autoBillHint')}</span>
        </span>
        <Switch checked={autoBill} onCheckedChange={(v) => onAutoBill(!!v)} disabled={!ready} />
      </label>

      <div className="flex flex-wrap gap-1.5">
        {MESSAGE_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setActive(key)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
              key === active
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border text-muted-foreground hover:text-foreground',
            )}
          >
            {t(`kind.${key}`)}
            {texts[key] !== undefined && texts[key] !== DEFAULT_MESSAGES[key] && <span className="ml-1">•</span>}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t(`when.${active}`)}</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <textarea
            ref={box}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            rows={9}
            disabled={!ready}
            className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-60"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('insert')}</span>
            {MESSAGE_PLACEHOLDERS.map((word) => (
              <button
                key={word}
                type="button"
                disabled={!ready}
                onClick={() => insert(word)}
                className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] hover:bg-muted disabled:opacity-50"
                title={t(`placeholder.${word}`)}
              >
                {`{${word}}`}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t('boldHint')}</span>
            <span>
              {value.length}/{MAX_MESSAGE_LENGTH}
            </span>
          </div>
          {edited && (
            <Button size="xs" variant="ghost" onClick={reset} disabled={!ready}>
              <RotateCcw className="h-3 w-3" />
              {t('reset')}
            </Button>
          )}
        </div>

        <div className="rounded-xl bg-[#0b141a] p-3">
          <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-white/50">{t('preview')}</p>
          <div className="ml-auto max-w-[92%] rounded-lg rounded-tr-none bg-[#005c4b] px-3 py-2 text-[13px] leading-relaxed text-white shadow">
            <WhatsAppText text={preview} />
            {(active === 'request' || active === 'reminder') && (
              <div className="-mx-3 mt-2 border-t border-white/15 pt-2 text-center text-[13px] font-medium text-sky-300">
                {t('payNow')}
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">{t('templatesNote')}</p>
    </Card>
  );
}

/** WhatsApp formatting for the preview: *bold*, _italic_, line breaks. */
function WhatsAppText({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <span key={i} className="block min-h-[1em] whitespace-pre-wrap break-words">
          {line.split(/(\*[^*\n]+\*|_[^_\n]+_)/g).map((part, j) =>
            /^\*[^*]+\*$/.test(part) ? (
              <strong key={j}>{part.slice(1, -1)}</strong>
            ) : /^_[^_]+_$/.test(part) ? (
              <em key={j}>{part.slice(1, -1)}</em>
            ) : (
              <span key={j}>{part}</span>
            ),
          )}
        </span>
      ))}
    </>
  );
}
