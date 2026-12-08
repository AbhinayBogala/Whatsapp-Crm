"use client";

import { useEffect } from "react";

type BadgeNavigator = Navigator & {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

/**
 * Show `count` on the installed app's icon, like WhatsApp's unread
 * number (the Badging API). Works where the browser supports it:
 * installed DevilX on Windows / macOS (Chrome, Edge) and on iPhone /
 * iPad home screens with notifications allowed. Elsewhere it does
 * nothing. While the app is closed, the service worker keeps the
 * number current from each push (public/sw.js).
 */
export function useAppBadge(count: number) {
  useEffect(() => {
    const nav = navigator as BadgeNavigator;
    if (typeof nav.setAppBadge !== "function") return;
    const done = count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.();
    done?.catch(() => {
      // Not installed / permission not granted: nothing to show.
    });
  }, [count]);
}
