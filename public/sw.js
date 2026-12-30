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

function openNudge(id) {
  return self.clients.openWindow(`/?nudge=${encodeURIComponent(id)}`);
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
      await self.registration.showNotification(title, {
        body,
        tag: "break",
        renotify: true,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { id },
        actions: [
          { action: "taken", title: "Take a break" },
          { action: "snoozed", title: "10 more min" },
        ],
      });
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
        if (response.status === 401 || response.status === 409 || !response.ok) {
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
            label: "This device",
          }),
        });
      } catch {
        // The browser will try again on the next subscription change.
      }
    })(),
  );
});
