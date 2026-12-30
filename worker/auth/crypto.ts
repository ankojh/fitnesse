const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const TOKEN_KEY_BYTES = 32;
const IV_BYTES = 12;
const RANDOM_TOKEN_BYTES = 32;

export class TokenKeyError extends Error {
  constructor() {
    super("TOKEN_KEY must be 32 bytes of base64");
    this.name = "TokenKeyError";
  }
}

function bytesToBinary(bytes: Uint8Array): string {
  let result = "";
  for (const byte of bytes) {
    result += String.fromCharCode(byte);
  }
  return result;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    throw new Error("Invalid base64url");
  }
  const standard = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("Invalid base64url");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  if (
    key.length === 0 ||
    !/^[A-Za-z0-9+/_-]+={0,2}$/.test(key) ||
    key.length % 4 === 1
  ) {
    throw new TokenKeyError();
  }
  const standard = key.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new TokenKeyError();
  }
  if (binary.length !== TOKEN_KEY_BYTES) {
    throw new TokenKeyError();
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function isValidTokenKey(key: string | undefined): key is string {
  if (typeof key !== "string") return false;
  try {
    decodeKey(key);
    return true;
  } catch {
    return false;
  }
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_TOKEN_BYTES));
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(input),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function importAesKey(key: string): Promise<CryptoKey> {
  const raw = decodeKey(key);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encrypt(
  plain: string,
  userId: string,
  key: string,
): Promise<string> {
  const cryptoKey = await importAesKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: textEncoder.encode(userId),
    },
    cryptoKey,
    textEncoder.encode(plain),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decrypt(
  value: string,
  userId: string,
  key: string,
): Promise<string> {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted token");
  }
  const iv = base64UrlToBytes(parts[1] ?? "");
  const ciphertext = base64UrlToBytes(parts[2] ?? "");
  if (iv.length !== IV_BYTES || ciphertext.length === 0) {
    throw new Error("Invalid encrypted token");
  }
  const cryptoKey = await importAesKey(key);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: textEncoder.encode(userId),
    },
    cryptoKey,
    ciphertext,
  );
  return textDecoder.decode(plain);
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifier = bytesToBase64Url(
    crypto.getRandomValues(new Uint8Array(RANDOM_TOKEN_BYTES)),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(verifier),
  );
  return {
    verifier,
    challenge: bytesToBase64Url(new Uint8Array(digest)),
  };
}

export function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}
