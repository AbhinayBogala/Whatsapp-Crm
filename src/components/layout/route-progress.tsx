"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * Thin red bar across the top of the screen while the app moves to
 * another page. Starts on a click on an internal link to a different
 * page, creeps towards 90% while the page loads, and completes when the
 * new path renders. Never stays stuck: it gives up after 10 seconds.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const [progress, setProgress] = useState<number | null>(null);
  const timers = useRef<{ tick?: ReturnType<typeof setInterval>; stop?: ReturnType<typeof setTimeout> }>({});

  // Start on a click on a same-origin link to another path.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || !a.href || a.target === "_blank" || a.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;

      clearInterval(timers.current.tick);
      clearTimeout(timers.current.stop);
      setProgress(8);
      timers.current.tick = setInterval(() => {
        setProgress((p) => (p === null ? p : Math.min(90, p + (90 - p) * 0.12)));
      }, 200);
      timers.current.stop = setTimeout(() => {
        clearInterval(timers.current.tick);
        setProgress(null);
      }, 10_000);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // The new page rendered: finish the bar, then hide it.
  useEffect(() => {
    clearInterval(timers.current.tick);
    clearTimeout(timers.current.stop);
    const t = timers.current;
    const done = setTimeout(() => setProgress((p) => (p === null ? p : 100)), 0);
    const hide = setTimeout(() => setProgress(null), 350);
    return () => {
      clearTimeout(done);
      clearTimeout(hide);
      clearInterval(t.tick);
    };
  }, [pathname]);

  if (progress === null) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[200] h-0.5" aria-hidden="true">
      <div
        className="h-full bg-primary shadow-[0_0_8px_var(--primary)] transition-[width,opacity] duration-200 ease-out"
        style={{ width: `${progress}%`, opacity: progress >= 100 ? 0 : 1 }}
      />
    </div>
  );
}
