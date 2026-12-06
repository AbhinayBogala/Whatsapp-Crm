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
// "Turn on notifications" comes back sooner: without it, announcements
// and new-message alerts never reach this device.
const PUSH_DISMISS_KEY = 'devilx:push-banner-dismissed';
const PUSH_DISMISS_DAYS = 3;
const noSnapshot = () => false;

function dismissedRecently(key = DISMISS_KEY, days = DISMISS_DAYS): boolean {
  try {
    const at = Number(localStorage.getItem(key) || 0);
    return Date.now() - at < days * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

type Mode = 'install' | 'ios-install' | 'notifications' | null;

/**
 * Nudge at the top of the dashboard:
 *   - phone browser → "Install DevilX" (or iOS Share instructions)
 *   - any device without push on → "Turn on notifications" (back after
 *     3 days if dismissed)
 *   - computer browser, push on → "Install DevilX" as a desktop app
 * Install nudges come back after two weeks. The full controls live in
 * Settings → Your profile.
 */
export function InstallAppBanner() {
  const t = useTranslations('Pwa');
  const pathname = usePathname();
  const canInstall = useSyncExternalStore(subscribeInstallPrompt, canPromptInstall, noSnapshot);
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);

  const decide = useCallback(async () => {
    const mobile = isIos() || isAndroid();

    // Phones install first: on iPhone, push only works inside the
    // installed app.
    if (mobile && !isStandalone()) {
      if (dismissedRecently()) return setMode(null);
      if (canPromptInstall()) return setMode('install');
      if (isIos()) return setMode('ios-install');
      return setMode(null);
    }

    // Every device that can: ask for notifications until they're on.
    const pushReady =
      !!vapidPublicKey() &&
      getPushSupport() === 'supported' &&
      !(typeof Notification !== 'undefined' && Notification.permission === 'denied');
    if (pushReady && !dismissedRecently(PUSH_DISMISS_KEY, PUSH_DISMISS_DAYS)) {
      const sub = await getCurrentPushSubscription().catch(() => null);
      if (!sub || Notification.permission !== 'granted') return setMode('notifications');
    }

    // Computers: offer the desktop app once notifications are sorted.
    if (!mobile && !isStandalone() && canPromptInstall() && !dismissedRecently()) {
      return setMode('install');
    }
    setMode(null);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void decide();
    window.addEventListener(PUSH_CHANGE_EVENT, decide);
    return () => window.removeEventListener(PUSH_CHANGE_EVENT, decide);
  }, [decide, canInstall]);

  function dismiss() {
    try {
      localStorage.setItem(mode === 'notifications' ? PUSH_DISMISS_KEY : DISMISS_KEY, String(Date.now()));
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
    <div className="mb-4 flex items-center gap-3 rounded-xl border border-primary/25 bg-gradient-to-r from-primary/15 via-primary/5 to-transparent p-3">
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
