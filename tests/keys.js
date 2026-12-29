import {
  generateKeyPairSync,
  privateDecrypt,
  createDecipheriv,
} from "node:crypto";

const decode = (value) => Buffer.from(value, "base64");

export function deviceKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const spki = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const unwrap = (data) =>
    privateDecrypt({ key: privateKey, oaepHash: "sha256" }, decode(data));
  function decrypt({ wrapped, iv, ciphertext }) {
    const decipher = createDecipheriv(
        "aes-256-gcm",
        unwrap(wrapped),
        decode(iv),
      ),
      body = decode(ciphertext);
    decipher.setAuthTag(body.subarray(-16));
    return Buffer.concat([
      decipher.update(body.subarray(0, -16)),
      decipher.final(),
    ]).toString();
  }
  return { spki, unwrap, decrypt };
}
