// The mailbox still runs its own verification and encryption code. Only the
// hardware authenticator and the Web Push payload builder are substituted.
import { mock } from "node:test";

const options = async (params) => ({ ...params, challenge: "YWJj" });
export const generateRegistrationOptions = mock.fn(options);
export const generateAuthenticationOptions = mock.fn(options);
export const verifyRegistrationResponse = mock.fn(async ({ response }) => ({
  verified: true,
  registrationInfo: {
    credential: { id: response.id, publicKey: Uint8Array.of(1, 2), counter: 0 },
  },
}));
export const verifyAuthenticationResponse = mock.fn(async ({ credential }) => ({
  verified: true,
  authenticationInfo: { newCounter: credential.counter + 1 },
}));
export const buildPushPayload = mock.fn(async () => ({
  method: "POST",
  body: "payload",
}));
