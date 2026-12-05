"use client";

import { useEffect } from "react";
import { initInstallPromptCapture } from "@/lib/pwa/install-prompt";

/**
 * Registers /sw.js once per page load. The worker is what makes the
 * site installable and what receives push notifications; it never
 * caches app data (see public/sw.js).
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    initInstallPromptCapture();
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch((err) => {
        console.warn("[pwa] service worker registration failed:", err);
      });
  }, []);
  return null;
}
