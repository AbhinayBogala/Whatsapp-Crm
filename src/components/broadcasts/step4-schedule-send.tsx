'use client';

import { useEffect, useState } from 'react';
import { countAudience, type AudienceConfig } from '@/lib/broadcast-audience';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ArrowLeft, Send, Loader2, Users, Save, CalendarClock, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { validateScheduleTime } from '@/lib/broadcast-schedule-time';

export type SendTiming = 'now' | 'later';

/** "YYYY-MM-DDTHH:mm" in the browser's local time, for <input type="datetime-local">. */
function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Default suggestion: the next whole hour at least 30 minutes away. */
export function defaultScheduleValue(now: Date = new Date()): string {
  const d = new Date(now.getTime() + 30 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return toLocalInputValue(d);
}

interface Step4Props {
  name: string;
  onNameChange: (name: string) => void;
  template: MessageTemplate;
  audience: AudienceConfig;
  onSend: () => void;
  onSaveDraft?: () => void;
  onBack: () => void;
  isProcessing: boolean;
  progress: number;
  timing: SendTiming;
  onTimingChange: (timing: SendTiming) => void;
  /** Local "YYYY-MM-DDTHH:mm" value of the schedule picker. */
  scheduleValue: string;
  onScheduleValueChange: (value: string) => void;
}

export function Step4ScheduleSend({
  name,
  onNameChange,
  template,
  audience,
  onSend,
  onSaveDraft,
  onBack,
  isProcessing,
  progress,
  timing,
  onTimingChange,
  scheduleValue,
  onScheduleValueChange,
}: Step4Props) {
  const t = useTranslations('Broadcasts.wizard');
  const scheduledDate = scheduleValue ? new Date(scheduleValue) : new Date(NaN);
  const scheduleCheck =
    timing === 'later' ? validateScheduleTime(scheduledDate) : 'ok';
  const scheduleError =
    scheduleCheck === 'too_soon'
      ? t('scheduleSend.errTooSoon')
      : scheduleCheck === 'too_far'
        ? t('scheduleSend.errTooFar')
        : scheduleCheck === 'invalid'
          ? t('scheduleSend.errInvalid')
          : null;
  const scheduledLabel =
    scheduleCheck === 'ok' && timing === 'later'
      ? scheduledDate.toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : '';
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const canSubmit = !!name.trim() && !isProcessing && !scheduleError;
  const [showConfirm, setShowConfirm] = useState(false);
  const [estimatedReach, setEstimatedReach] = useState<number>(0);
  const [loadingReach, setLoadingReach] = useState(true);

  useEffect(() => {
    async function calculateReach() {
      setLoadingReach(true);
      try {
        setEstimatedReach((await countAudience(createClient(), audience)) ?? 0);
      } catch {
        setEstimatedReach(0);
      } finally {
        setLoadingReach(false);
      }
    }

    calculateReach();
  }, [audience]);

  const audienceLabel =
    audience.type === 'all'
      ? t('scheduleSend.audienceAll')
      : audience.type === 'tags'
        ? t('scheduleSend.audienceTags')
        : audience.type === 'csv'
          ? t('scheduleSend.audienceCsv')
          : t('scheduleSend.audienceField');

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('scheduleSend.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('scheduleSend.subtitle')}
        </p>
      </div>

      {/* Broadcast Name */}
      <div>
        <label className="mb-1.5 block text-sm font-medium text-foreground">{t('scheduleSend.broadcastName')}</label>
        <Input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={t('scheduleSend.broadcastNamePlaceholder')}
          className="border-border bg-muted text-foreground placeholder:text-muted-foreground"
        />
      </div>

      {/* Summary Card */}
      <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
        <p className="text-sm font-medium text-foreground">{t('scheduleSend.summary')}</p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.template')}</p>
            <p className="text-foreground">{template.name}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.audience')}</p>
            <p className="text-foreground">{audienceLabel}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.estimatedReach')}</p>
            <div className="flex items-center gap-1.5">
              {loadingReach ? (
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
              ) : (
                <>
                  <Users className="h-3.5 w-3.5 text-primary" />
                  <p className="font-medium text-foreground">{estimatedReach.toLocaleString()}</p>
                </>
              )}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.language')}</p>
            <p className="text-foreground">{template.language ?? 'en_US'}</p>
          </div>
        </div>
      </div>

      {/* When to send */}
      <div className="space-y-3">
        <p className="text-sm font-medium text-foreground">{t('scheduleSend.whenTitle')}</p>
        <div className="grid gap-3 sm:grid-cols-2" role="radiogroup">
          {(['now', 'later'] as const).map((option) => {
            const active = timing === option;
            const Icon = option === 'now' ? Send : CalendarClock;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isProcessing}
                onClick={() => onTimingChange(option)}
                className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors disabled:opacity-60 ${
                  active
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                    : 'border-border bg-card/50 hover:bg-muted/50'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span>
                  <span className="block text-sm font-medium text-foreground">
                    {option === 'now' ? t('scheduleSend.sendNowOption') : t('scheduleSend.scheduleOption')}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {option === 'now'
                      ? t('scheduleSend.sendNowOptionDesc')
                      : t('scheduleSend.scheduleOptionDesc')}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {timing === 'later' && (
          <div className="grid gap-1.5 sm:max-w-xs">
            <label htmlFor="broadcast-schedule" className="text-sm font-medium text-foreground">
              {t('scheduleSend.scheduleLabel')}
            </label>
            <Input
              id="broadcast-schedule"
              type="datetime-local"
              value={scheduleValue}
              onChange={(e) => onScheduleValueChange(e.target.value)}
              disabled={isProcessing}
              aria-invalid={!!scheduleError}
              className="border-border bg-muted text-foreground"
            />
            <p className={`text-xs ${scheduleError ? 'text-red-500' : 'text-muted-foreground'}`}>
              {scheduleError ?? t('scheduleSend.scheduleHint', { tz: timeZone })}
            </p>
          </div>
        )}

        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" />
          {t('scheduleSend.optedOutNote')}
        </p>
      </div>

      {/* Processing overlay */}
      {isProcessing && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <p className="text-sm font-medium text-foreground">{t('scheduleSend.sending')}</p>
            </div>
            <span className="text-xs font-medium text-primary">{progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted">
            <div
              className="h-1.5 rounded-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          disabled={isProcessing}
          className="border-border text-muted-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>

        <div className="flex items-center gap-2">
          {onSaveDraft && (
            <Button
              variant="outline"
              onClick={onSaveDraft}
              disabled={!name.trim() || isProcessing}
              className="border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {t('scheduleSend.saveDraft')}
            </Button>
          )}

          <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
          <DialogTrigger
            render={
              <Button
                disabled={!canSubmit}
                className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              />
            }
          >
            {timing === 'later' ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            {timing === 'later' ? t('scheduleSend.scheduleButton') : t('scheduleSend.sendNow')}
          </DialogTrigger>
          <DialogContent className="border-border bg-popover sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-popover-foreground">
                {timing === 'later' ? t('scheduleSend.confirmScheduleTitle') : t('scheduleSend.confirmTitle')}
              </DialogTitle>
              <DialogDescription className="text-muted-foreground">
                {timing === 'later'
                  ? t.rich('scheduleSend.confirmScheduleDesc', {
                      count: estimatedReach,
                      template: template.name,
                      when: scheduledLabel,
                      b: (chunks) => (
                        <span className="font-medium text-popover-foreground">{chunks}</span>
                      ),
                    })
                  : t.rich('scheduleSend.confirmDesc', {
                      count: estimatedReach,
                      template: template.name,
                      b: (chunks) => (
                        <span className="font-medium text-popover-foreground">{chunks}</span>
                      ),
                    })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowConfirm(false)}
                className="border-border text-muted-foreground"
              >
                {t('cancel')}
              </Button>
              <Button
                onClick={() => {
                  setShowConfirm(false);
                  onSend();
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {timing === 'later' ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                {timing === 'later' ? t('scheduleSend.scheduleButton') : t('scheduleSend.sendNow')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </div>
    </div>
  );
}
