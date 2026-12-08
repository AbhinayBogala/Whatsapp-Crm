/* DevilX Connect service worker.
 *
 * Three jobs, nothing more:
 *   1. Show push notifications for new customer messages, and open the
 *      right chat when one is tapped.
 *   2. Show a small "you're offline" page when a page can't load.
 *   3. Make the site installable as an app.
 *
 * It deliberately does NOT cache app pages or data: every request goes
 * to the network, so agents never see stale chats after a deploy.
 * Bump VERSION when offline.html changes.
 */

const VERSION = "v1";
const OFFLINE_CACHE = `devilx-offline-${VERSION}`;
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/icons/icon-192.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("devilx-offline-") && key !== OFFLINE_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Page loads only: try the network, fall back to the offline page.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match(OFFLINE_URL).then((res) => res || Response.error()),
    ),
  );
});

/** Whether an open, visible window already shows this conversation. */
async function isConversationOnScreen(conversationId) {
  if (!conversationId) return false;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => {
    if (client.visibilityState !== "visible") return false;
    try {
      const url = new URL(client.url);
      return url.pathname.startsWith("/inbox") && url.searchParams.get("c") === conversationId;
    } catch {
      return false;
    }
  });
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : "", body: "" };
  }

  // Only what was sent: the title, and the message under it. No app name
  // added here (the phone shows its own app label above, which a website
  // cannot change). Without a title, the message itself becomes the title.
  const title = data.title || data.body || "";
  const options = {
    body: data.title ? data.body || "" : "",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    // One notification per chat: a newer message replaces the older one.
    tag: data.tag || data.conversationId || "devilx",
    renotify: true,
    vibrate: [80, 40, 80],
    timestamp: data.timestamp || Date.now(),
    data: { url: data.url || "/inbox" },
  };

  // The number on the app icon (unread chats), like WhatsApp — kept
  // current even while DevilX is closed. Browsers without the Badging
  // API skip this.
  if (typeof data.badgeCount === "number" && self.navigator && "setAppBadge" in self.navigator) {
    const setBadge =
      data.badgeCount > 0
        ? self.navigator.setAppBadge(data.badgeCount)
        : self.navigator.clearAppBadge();
    event.waitUntil(setBadge.catch(() => undefined));
  }

  // Open DevilX pages refresh what the push is about (the platform
  // admin's bug-report count) without waiting for their next poll.
  if (data.kind) {
    event.waitUntil(
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((windows) => windows.forEach((w) => w.postMessage({ type: data.kind }))),
    );
  }

  event.waitUntil(
    isConversationOnScreen(data.conversationId).then(async (onScreen) => {
      if (!onScreen) return self.registration.showNotification(title, options);
      // The agent is already looking at this chat, so no alert. But every
      // push must still show a notification: iPhones cancel the device's
      // push subscription after a few pushes that show nothing. So show a
      // silent one and close it straight away.
      const tag = `quiet-${options.tag}`;
      await self.registration.showNotification(title, {
        ...options,
        tag,
        renotify: false,
        silent: true,
        vibrate: undefined,
      });
      const shown = await self.registration.getNotifications({ tag });
      shown.forEach((n) => n.close());
      return undefined;
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || "/inbox",
    self.location.origin,
  ).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      // Reuse an open DevilX window if there is one.
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          await client.focus();
          if ("navigate" in client) await client.navigate(target);
          return;
        } catch {
          // Fall through to opening a new window.
        }
      }
      await self.clients.openWindow(target);
    }),
  );
});

// The browser rotated the push subscription: register the new one.
self.addEventListener("pushsubscriptionchange", (event) => {
  const oldSub = event.oldSubscription;
  const options = oldSub && oldSub.options;
  if (!options || !options.applicationServerKey) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey })
      .then((sub) =>
        fetch("/api/push/subscribe", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subscription: sub.toJSON(),
            replaces: oldSub ? oldSub.endpoint : null,
          }),
        }),
      )
      .catch(() => undefined),
  );
});
