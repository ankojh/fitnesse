import { webcrypto } from "node:crypto";

const { subtle } = webcrypto;

const pair = await subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);
const jwk = await subtle.exportKey("jwk", pair.privateKey);
const publicKeyBytes = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(jwk.x, "base64url"),
  Buffer.from(jwk.y, "base64url"),
]);
const output = {
  kty: "EC",
  crv: "P-256",
  x: jwk.x,
  y: jwk.y,
  d: jwk.d,
  alg: "ES256",
};

console.log("Add these lines to your ignored .dev.vars file:");
console.log(`VAPID_PUBLIC_KEY=${publicKeyBytes.toString("base64url")}`);
console.log(`VAPID_PRIVATE_JWK=${JSON.stringify(output)}`);
