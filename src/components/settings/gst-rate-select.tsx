'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Input } from '@/components/ui/input';
import { GST_RATES } from '@/lib/payments/rules';
import { cn } from '@/lib/utils';

const isSlab = (v: string) => (GST_RATES as readonly number[]).includes(Number(v)) && v.trim() !== '';

/**
 * A GST rate: one of India's slabs, or a custom rate typed in (like 3 or
 * 0.25). With `defaultLabel`, a "use the shop default" choice is offered,
 * whose value is "default".
 */
export function GstRateSelect({
  value,
  onChange,
  defaultLabel,
  disabled,
  className,
}: {
  /** A rate as text ("18", "0.25"), or "default". */
  value: string;
  onChange: (value: string) => void;
  defaultLabel?: string;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('Payments.gst');
  // Custom is on when the saved rate isn't a slab, or the team picked it.
  const [custom, setCustom] = useState(() => value !== 'default' && !isSlab(value));
  const selected = custom ? 'custom' : value;

  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <select
        disabled={disabled}
        value={selected}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'custom') {
            setCustom(true);
            if (value === 'default') onChange('');
            return;
          }
          setCustom(false);
          onChange(v);
        }}
        className="h-9 min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 text-sm sm:max-w-56"
      >
        {defaultLabel && <option value="default">{defaultLabel}</option>}
        {GST_RATES.map((r) => (
          <option key={r} value={String(r)}>
            {r}%
          </option>
        ))}
        <option value="custom">{t('customRate')}</option>
      </select>
      {custom && (
        <span className="flex items-center gap-1">
          <Input
            disabled={disabled}
            value={value === 'default' ? '' : value}
            onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, '').slice(0, 6))}
            inputMode="decimal"
            placeholder="3"
            aria-label={t('customRate')}
            className="h-9 w-20 text-right"
            autoFocus
          />
          <span className="text-sm text-muted-foreground">%</span>
        </span>
      )}
    </div>
  );
}
