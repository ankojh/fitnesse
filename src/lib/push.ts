export interface BrowserPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
}

const DEVICE_ID_KEY = "fitnesse.pushDeviceId";

export function storedPushDeviceId(): string | null {
  try {
    return window.localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

export function rememberPushDeviceId(id: string): void {
  try {
    window.localStorage.setItem(DEVICE_ID_KEY, id);
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

export function forgetPushDeviceId(): void {
  try {
    window.localStorage.removeItem(DEVICE_ID_KEY);
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

export function isPushSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof window !== "undefined" &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const displayStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const nav = navigator as Navigator & { standalone?: boolean };
  return displayStandalone || nav.standalone === true;
}

export function iosSupportsWebPush(): boolean {
  if (typeof navigator === "undefined") return false;
  const match = /OS (\d+)[._](\d+)/.exec(navigator.userAgent || "");
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 16 || (major === 16 && minor >= 4);
}

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function browserDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Device";
  const ua = navigator.userAgent || "";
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

export function notificationPermission(): NotificationPermission | "unsupported" {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

export async function enableBrowserPush(
  publicKey: string,
): Promise<
  | { status: "subscribed"; subscription: BrowserPushSubscription }
  | { status: "denied" }
  | { status: "dismissed" }
> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { status: permission === "denied" ? "denied" : "dismissed" };
  }
  const registration = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const wantedKey = urlBase64ToUint8Array(publicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    const existingKey = subscription.options?.applicationServerKey;
    if (
      existingKey &&
      !sameBytes(new Uint8Array(existingKey), wantedKey)
    ) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: wantedKey,
    });
  }
  const json = subscription.toJSON();
  const endpoint = json.endpoint ?? subscription.endpoint;
  let p256dh = json.keys?.p256dh;
  let auth = json.keys?.auth;
  if (!p256dh) {
    const key = subscription.getKey("p256dh");
    if (key) p256dh = bufferToBase64Url(key);
  }
  if (!auth) {
    const key = subscription.getKey("auth");
    if (key) auth = bufferToBase64Url(key);
  }
  if (!endpoint || !p256dh || !auth) {
    throw new Error("The browser did not return a complete push subscription.");
  }
  return {
    status: "subscribed",
    subscription: {
      endpoint,
      keys: { p256dh, auth },
      label: browserDeviceLabel(),
    },
  };
}

export async function removeBrowserPushSubscription(): Promise<void> {
  forgetPushDeviceId();
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await subscription.unsubscribe();
  } catch {
    // Signing out still proceeds if the browser cannot unsubscribe.
  }
}
