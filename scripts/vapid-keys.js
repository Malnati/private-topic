import { generateKeyPairSync } from "node:crypto";

export function vapidKeys() {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const { x, y, d } = privateKey.export({ format: "jwk" });
  const publicKey = Buffer.concat([
    Buffer.of(4),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]).toString("base64url");
  return { publicKey, privateKey: d };
}
