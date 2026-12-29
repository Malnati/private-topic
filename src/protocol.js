import { Buffer } from "node:buffer";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { buildPushPayload } from "@block65/webcrypto-web-push";

export function check(condition, status = 403) {
  if (!condition) throw new Refusal(status);
}
export class Refusal extends Error {
  constructor(status) {
    super("Operação recusada");
    this.status = status;
  }
}

export const random = (size = 32) =>
  crypto.getRandomValues(new Uint8Array(size));
const base64 = (value) => Buffer.from(value).toString("base64");
export const token = (size = 32) =>
  Buffer.from(random(size)).toString("base64url");
export const id = () => Buffer.from(random(16)).toString("hex");
export const digest = async (text) =>
  Buffer.from(
    await crypto.subtle.digest("SHA-256", Buffer.from(text)),
  ).toString("hex");

async function seal(spki, bytes) {
  const key = await crypto.subtle.importKey(
    "spki",
    Buffer.from(spki, "base64"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  check(
    [2048, 3072, 4096].includes(key.algorithm.modulusLength) &&
      base64(key.algorithm.publicExponent) === "AQAB",
  );
  return base64(await crypto.subtle.encrypt("RSA-OAEP", key, bytes));
}

export async function envelope(spki, text) {
  const secret = random();
  const iv = random(12);
  const key = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, [
    "encrypt",
  ]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    Buffer.from(text),
  );
  return {
    wrapped: await seal(spki, secret),
    iv: base64(iv),
    ciphertext: base64(ciphertext),
  };
}

const algorithms = [-7, -257];

export async function begin(origin, spki, credential) {
  const rpID = new URL(origin).hostname;
  const options = credential
    ? await generateAuthenticationOptions({
        rpID,
        userVerification: "required",
        allowCredentials: [{ id: credential }],
      })
    : await generateRegistrationOptions({
        rpID,
        rpName: "Private Messagens",
        userName: token(12),
        supportedAlgorithmIDs: algorithms,
        authenticatorSelection: { userVerification: "required" },
      });
  // The PWA reconstructs the challenge using its non-exportable RSA key.
  const { challenge, ...publicOptions } = options;
  const sealed = await seal(spki, Buffer.from(challenge, "base64url"));
  return { challenge, reply: { id: token(), options: publicOptions, sealed } };
}

export async function deviceId(credential, spki) {
  const fingerprint = await digest(
    base64(Buffer.from(credential, "base64url")) + "." + spki,
  );
  return fingerprint.slice(0, 32);
}

export async function verify(origin, params, response, device) {
  const client = JSON.parse(
    Buffer.from(response.response.clientDataJSON, "base64url"),
  );
  check(!client.crossOrigin && !("topOrigin" in client));
  const options = {
    response,
    expectedChallenge: params.challenge,
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    requireUserVerification: true,
  };
  if (params.action === "pair") {
    const result = await verifyRegistrationResponse({
      ...options,
      supportedAlgorithmIDs: algorithms,
    });
    check(result.verified);
    const { id, publicKey, counter } = result.registrationInfo.credential;
    check(id === response.id);

    return {
      device: await deviceId(id, params.spki),
      credential: id,
      key: base64(publicKey),
      counter,
    };
  }
  check(response.id === device.credential);
  const result = await verifyAuthenticationResponse({
    ...options,
    credential: {
      id: device.credential,
      publicKey: Buffer.from(device.verifier, "base64"),
      counter: device.counter,
    },
  });
  check(result.verified);
  return { counter: result.authenticationInfo.newCounter };
}

export async function validatePush({ endpoint, auth, p256dh }) {
  const url = new URL(endpoint);
  check(
    typeof endpoint === "string" &&
      endpoint.length <= 2048 &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.port &&
      ([
        "web.push.apple.com",
        "fcm.googleapis.com",
        "updates.push.services.mozilla.com",
      ].includes(url.hostname) ||
        // Chromium also issues FCM endpoints on this host. Only allow delivery URLs.
        /^https:\/\/jmt17\.google\.com\/fcm\/send\/[A-Za-z0-9:_-]+$/.test(
          endpoint,
        )) &&
      typeof auth === "string" &&
      typeof p256dh === "string" &&
      /^[A-Za-z0-9_-]{22}$/.test(auth) &&
      /^[A-Za-z0-9_-]{87}$/.test(p256dh),
  );
  await crypto.subtle.importKey(
    "raw",
    Buffer.from(p256dh, "base64url"),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  return { endpoint: url.href, keys: { auth, p256dh } };
}

export async function push(subscription, vapid, ttl) {
  const payload = await buildPushPayload(
    { data: "Nova atividade", options: { ttl } },
    subscription,
    vapid,
  );
  const response = await fetch(subscription.endpoint, {
    ...payload,
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  return response.status;
}
