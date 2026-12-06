'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  BellRing,
  CheckCircle2,
  CircleAlert,
  Download,
  Loader2,
  Send,
  Share,
  Monitor,
  Smartphone,
  SquarePlus,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import {
  canPromptInstall,
  promptInstall,
  subscribeInstallPrompt,
} from '@/lib/pwa/install-prompt';
import {
  PUSH_CHANGE_EVENT,
  disablePush,
  enablePush,
  getCurrentPushSubscription,
  getPushSupport,
  isAndroid,
  isIos,
  isStandalone,
  sendTestPush,
  vapidPublicKey,
  type PushSupport,
} from '@/lib/push/client';
import { cn } from '@/lib/utils';

const noSnapshot = () => false;

/**
 * "Mobile app & push notifications" — install DevilX to the home screen
 * and turn on push alerts for new customer messages on this device.
 * Both are per-device: each phone or computer opts in separately.
 */
export function MobileAppCard({ className }: { className?: string }) {
  const t = useTranslations('Pwa');

  const canInstall = useSyncExternalStore(subscribeInstallPrompt, canPromptInstall, noSnapshot);
  const [standalone, setStandalone] = useState(false);
  const [ios, setIos] = useState(false);
  // Phone or tablet vs computer: each sees only its own install steps
  // and wording.
  const [mobile, setMobile] = useState(false);
  const [support, setSupport] = useState<PushSupport>('unsupported');
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('unsupported');
  const [subscribed, setSubscribed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(async () => {
    setStandalone(isStandalone());
    setIos(isIos());
    setMobile(isIos() || isAndroid());
    const s = getPushSupport();
    setSupport(s);
    setPermission(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
    const sub = await getCurrentPushSubscription().catch(() => null);
    setSubscribed(!!sub);
    setChecking(false);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    window.addEventListener(PUSH_CHANGE_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(PUSH_CHANGE_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  const configured = !!vapidPublicKey();
  const denied = permission === 'denied';
  const pushOn = subscribed && permission === 'granted';

  async function handleInstall() {
    const accepted = await promptInstall();
    if (accepted) toast.success(t('installed'));
  }

  async function handleToggle(next: boolean) {
    setBusy(true);
    try {
      if (next) {
        const result = await enablePush();
        if (result === 'denied') toast.error(t('toastDenied'));
        else if (result === 'not-configured') toast.error(t('notConfigured'));
        else if (result === 'unsupported') toast.error(t('unsupported'));
        else toast.success(t('toastEnabled'));
      } else {
        await disablePush();
        toast.success(t('toastDisabled'));
      }
    } catch (err) {
      toast.error(t('toastFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      await sendTestPush();
      toast.success(t('toastTestSent'));
    } catch (err) {
      toast.error(t('toastFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setTesting(false);
    }
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          {mobile ? <Smartphone className="size-4 text-primary" /> : <Monitor className="size-4 text-primary" />}
          {t(mobile ? 'title' : 'desktopTitle')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t(mobile ? 'description' : 'desktopDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Install */}
        <div className="rounded-lg border border-border p-4">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Download className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{t(mobile ? 'installTitle' : 'desktopInstallTitle')}</p>
              {standalone ? (
                <p className="mt-1 flex items-center gap-1.5 text-sm text-primary">
                  <CheckCircle2 className="size-4" />
                  {t('installedHere')}
                </p>
              ) : canInstall ? (
                <>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t(mobile ? 'installDesc' : 'desktopInstallDesc')}</p>
                  <Button size="sm" onClick={handleInstall} className="mt-3">
                    <Download className="size-3.5" />
                    {t('installButton')}
                  </Button>
                </>
              ) : ios ? (
                <ol className="mt-2 space-y-1.5 text-xs text-muted-foreground">
                  <li className="flex items-center gap-1.5">
                    <span className="font-semibold text-foreground">1.</span>
                    {t.rich('iosStep1', {
                      icon: () => <Share className="inline size-3.5 text-foreground" aria-label="Share" />,
                    })}
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span className="font-semibold text-foreground">2.</span>
                    {t.rich('iosStep2', {
                      icon: () => <SquarePlus className="inline size-3.5 text-foreground" aria-hidden />,
                    })}
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span className="font-semibold text-foreground">3.</span>
                    {t('iosStep3')}
                  </li>
                </ol>
              ) : (
                <p className="mt-0.5 text-xs text-muted-foreground">{t(mobile ? 'installManual' : 'desktopInstallManual')}</p>
              )}
            </div>
          </div>
        </div>

        {/* Push */}
        <div className="rounded-lg border border-border p-4">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <BellRing className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-foreground">{t('pushTitle')}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t(mobile ? 'pushDesc' : 'desktopPushDesc')}</p>
                </div>
                {support === 'supported' && configured && !denied && (
                  <Switch
                    checked={pushOn}
                    onCheckedChange={handleToggle}
                    disabled={busy || checking}
                    aria-label={t('pushTitle')}
                  />
                )}
              </div>

              {!configured ? (
                <Notice tone="warn">{t('notConfigured')}</Notice>
              ) : support === 'ios-needs-install' ? (
                <Notice tone="info">{t('iosNeedsInstall')}</Notice>
              ) : support === 'unsupported' ? (
                <Notice tone="warn">{t('unsupported')}</Notice>
              ) : denied ? (
                <Notice tone="warn">{t('blocked')}</Notice>
              ) : pushOn ? (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <span className="flex items-center gap-1.5 text-xs text-primary">
                    <CheckCircle2 className="size-3.5" />
                    {t('pushOnHere')}
                  </span>
                  <Button size="sm" variant="outline" onClick={handleTest} disabled={testing}>
                    {testing ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                    {t('sendTest')}
                  </Button>
                </div>
              ) : null}

              {busy && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  {t('working')}
                </p>
              )}
            </div>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">{t('whoGetsIt')}</p>
      </CardContent>
    </Card>
  );
}

function Notice({ tone, children }: { tone: 'warn' | 'info'; children: React.ReactNode }) {
  return (
    <p
      className={cn(
        'mt-3 flex items-start gap-1.5 rounded-md px-2.5 py-2 text-xs',
        tone === 'warn'
          ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : 'bg-primary/5 text-muted-foreground',
      )}
    >
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
