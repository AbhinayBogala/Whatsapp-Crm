'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { BellRing, Download, Share, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import Image from 'next/image';
import { usePathname } from 'next/navigation';

import { Button } from '@/components/ui/button';
import {
  canPromptInstall,
  promptInstall,
  subscribeInstallPrompt,
} from '@/lib/pwa/install-prompt';
import {
  PUSH_CHANGE_EVENT,
  enablePush,
  getCurrentPushSubscription,
  getPushSupport,
  isAndroid,
  isIos,
  isStandalone,
  vapidPublicKey,
} from '@/lib/push/client';

const DISMISS_KEY = 'devilx:pwa-banner-dismissed';
const DISMISS_DAYS = 14;
const noSnapshot = () => false;

function dismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

type Mode = 'install' | 'ios-install' | 'notifications' | null;

/**
 * Phone-only nudge at the top of the dashboard:
 *   - in a mobile browser → "Install DevilX" (or iOS Share instructions)
 *   - inside the installed app without push → "Turn on notifications"
 * Dismissible for two weeks. Hidden on desktop-sized screens; the full
 * controls live in Settings → Your profile.
 */
export function InstallAppBanner() {
  const t = useTranslations('Pwa');
  const pathname = usePathname();
  const canInstall = useSyncExternalStore(subscribeInstallPrompt, canPromptInstall, noSnapshot);
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);

  const decide = useCallback(async () => {
    if (dismissedRecently()) return setMode(null);
    const mobile = isIos() || isAndroid();
    if (!mobile) return setMode(null);

    if (!isStandalone()) {
      if (canPromptInstall()) return setMode('install');
      if (isIos()) return setMode('ios-install');
      return setMode(null);
    }

    if (!vapidPublicKey() || getPushSupport() !== 'supported') return setMode(null);
    if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      return setMode(null);
    }
    const sub = await getCurrentPushSubscription().catch(() => null);
    setMode(sub && Notification.permission === 'granted' ? null : 'notifications');
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void decide();
    window.addEventListener(PUSH_CHANGE_EVENT, decide);
    return () => window.removeEventListener(PUSH_CHANGE_EVENT, decide);
  }, [decide, canInstall]);

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // ignore
    }
    setMode(null);
  }

  async function act() {
    setBusy(true);
    try {
      if (mode === 'install') {
        if (await promptInstall()) toast.success(t('installed'));
      } else if (mode === 'notifications') {
        const result = await enablePush();
        if (result === 'enabled') toast.success(t('toastEnabled'));
        else if (result === 'denied') toast.error(t('toastDenied'));
      }
    } catch (err) {
      toast.error(t('toastFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
      void decide();
    }
  }

  // The inbox fills the screen height; a banner there would push the
  // composer off the bottom.
  if (!mode || pathname?.startsWith('/inbox')) return null;

  return (
    <div className="mb-4 flex items-center gap-3 rounded-xl border border-primary/25 bg-gradient-to-r from-primary/15 via-primary/5 to-transparent p-3 md:hidden">
      <Image
        src="/icons/icon-192.png"
        alt=""
        width={40}
        height={40}
        className="size-10 shrink-0 rounded-xl"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">
          {mode === 'notifications' ? t('bannerPushTitle') : t('bannerInstallTitle')}
        </p>
        <p className="text-xs text-muted-foreground">
          {mode === 'ios-install'
            ? t.rich('bannerIosDesc', {
                icon: () => <Share className="inline size-3.5 align-text-bottom" aria-label="Share" />,
              })
            : mode === 'notifications'
              ? t('bannerPushDesc')
              : t('bannerInstallDesc')}
        </p>
      </div>
      {mode !== 'ios-install' && (
        <Button size="sm" onClick={act} disabled={busy} className="shrink-0">
          {mode === 'notifications' ? <BellRing className="size-3.5" /> : <Download className="size-3.5" />}
          {mode === 'notifications' ? t('bannerPushButton') : t('bannerInstallButton')}
        </Button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('dismiss')}
        className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
