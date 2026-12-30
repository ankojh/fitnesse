const FALLBACK_TITLE = "Ready for a short break?";
const FALLBACK_BODY = "Finish your thought first. Open Fitnesse to see why.";

function urlBase64ToUint8Array(value) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

function deviceLabel() {
  const ua = (self.navigator && self.navigator.userAgent) || "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

function isTestNudge(id) {
  return !id || id === "test";
}

async function sameOriginWindows() {
  const windowClients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  return windowClients.filter((client) => {
    try {
      return (
        new URL(client.url, self.location.origin).origin ===
        self.location.origin
      );
    } catch {
      return false;
    }
  });
}

async function focusExistingWindow() {
  const windows = await sameOriginWindows();
  if (windows.length === 0) return false;
  try {
    await windows[0].focus();
  } catch {
    // Focus can be refused by the browser; the window still exists.
  }
  return true;
}

async function postToWindows(message) {
  const windows = await sameOriginWindows();
  for (const client of windows) {
    try {
      client.postMessage(message);
    } catch {
      // One unavailable window must not stop the others.
    }
  }
}

async function focusTestNotification() {
  const focused = await focusExistingWindow();
  if (!focused) await self.clients.openWindow("/");
}

async function openNudge(id) {
  if (isTestNudge(id)) {
    await focusTestNotification();
    return;
  }
  const windows = await sameOriginWindows();
  if (windows.length > 0) {
    try {
      await windows[0].focus();
    } catch {
      // Focus can be refused by the browser; still message the existing window.
    }
    try {
      windows[0].postMessage({ type: "nudge", id });
    } catch {
      // If messaging fails, the user can still open the app themselves.
    }
    return;
  }
  await self.clients.openWindow(`/?nudge=${encodeURIComponent(id)}`);
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch {
        data = {};
      }
      const title =
        data && typeof data.title === "string" && data.title
          ? data.title
          : FALLBACK_TITLE;
      const body =
        data && typeof data.body === "string" && data.body
          ? data.body
          : FALLBACK_BODY;
      const id = data && typeof data.id === "string" ? data.id : "";
      const options = {
        body,
        tag: "break",
        renotify: true,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { id },
      };
      if (!isTestNudge(id)) {
        options.actions = [
          { action: "taken", title: "Take a break" },
          { action: "snoozed", title: "10 more min" },
        ];
      }
      await self.registration.showNotification(title, options);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const notification = event.notification;
  const data = notification.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  const action = event.action;
  event.waitUntil(
    (async () => {
      notification.close();
      if (isTestNudge(id)) {
        await focusTestNotification();
        return;
      }
      if (!action) {
        await openNudge(id);
        return;
      }
      try {
        const response = await fetch(
          `/api/nudges/${encodeURIComponent(id)}/action`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action }),
          },
        );
        if (response.ok) {
          await postToWindows({ type: "refresh" });
        } else {
          await openNudge(id);
        }
      } catch {
        await openNudge(id);
      }
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        let subscription = event.newSubscription || null;
        if (!subscription) {
          const response = await fetch("/api/push", {
            credentials: "same-origin",
          });
          if (!response.ok) return;
          const data = await response.json();
          if (!data || typeof data.publicKey !== "string" || !data.publicKey) {
            return;
          }
          subscription = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(data.publicKey),
          });
        }
        const json = subscription.toJSON ? subscription.toJSON() : null;
        const endpoint =
          (json && json.endpoint) || subscription.endpoint || "";
        const keys = (json && json.keys) || {};
        if (!endpoint || !keys.p256dh || !keys.auth) return;
        await fetch("/api/push/subscribe", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint,
            keys: { p256dh: keys.p256dh, auth: keys.auth },
            label: deviceLabel(),
          }),
        });
      } catch {
        // The browser will try again on the next subscription change.
      }
    })(),
  );
});
