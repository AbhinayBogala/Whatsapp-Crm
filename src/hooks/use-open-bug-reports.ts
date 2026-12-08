"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Live count of open bug reports, for the platform admin's header badge.
 *
 * bug_reports has no client read policy (migration 083), so there is no
 * realtime feed: the count is fetched from the admin API every 30
 * seconds while the page is visible, at once when the tab comes back
 * into view, and whenever something in this tab says reports changed
 * (`notifyBugReportsChanged`, e.g. the admin changed a status, or a
 * bug-report push arrived through the service worker).
 *
 * One shared poller for the whole page, however many components read it.
 */

const POLL_MS = 30_000;
const CHANGED_EVENT = "devilx:bug-reports-changed";

let count = 0;
let subscribers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

async function refresh() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  try {
    const res = await fetch("/api/admin/bug-reports/count", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { open?: number };
    const next = typeof data.open === "number" ? data.open : 0;
    if (next !== count) {
      count = next;
      emit();
    }
  } catch {
    // Offline or signed out: keep the last count.
  }
}

const onVisible = () => {
  if (document.visibilityState === "visible") void refresh();
};
const onChanged = () => void refresh();
const onWorkerMessage = (e: MessageEvent) => {
  if (e.data && e.data.type === "bug-report") void refresh();
};

function start() {
  void refresh();
  timer = setInterval(refresh, POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener(CHANGED_EVENT, onChanged);
  navigator.serviceWorker?.addEventListener("message", onWorkerMessage);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener(CHANGED_EVENT, onChanged);
  navigator.serviceWorker?.removeEventListener("message", onWorkerMessage);
}

/** Tell every badge on the page to re-read the count. */
export function notifyBugReportsChanged() {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Open bug reports; always 0 when `enabled` is false (not a platform admin). */
export function useOpenBugReports(enabled: boolean): number {
  const value = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => count,
    () => 0,
  );

  useEffect(() => {
    if (!enabled) return;
    subscribers += 1;
    if (subscribers === 1) start();
    return () => {
      subscribers -= 1;
      if (subscribers === 0) stop();
    };
  }, [enabled]);

  return enabled ? value : 0;
}
