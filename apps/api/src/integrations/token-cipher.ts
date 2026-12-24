import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encrypts OAuth tokens before they are stored — plan §7.2, §13.3.
 *
 * AES-256-GCM, with the key derived from the application secret by HKDF.
 * §13.3 asks for envelope encryption through a KMS; there is no KMS on a
 * laptop, and deployment is local-only for now (decision 18), so the key
 * material is the secret the install already has. ADR-0013 records that. What
 * this does buy is the property §7.2 actually names: a copy of the database —
 * a dump, a backup, a screenshot of a table — does not contain a usable
 * token.
 *
 * The derivation is labelled, so this key is not the session-signing key even
 * though both come from `AUTH_SECRET`, and the label carries a version so the
 * scheme can change without guessing which rows used which.
 */

const FORMAT = "v1";
const KEY_INFO = "flowgraph/connected-account-tokens/v1";
const KEY_SALT = "flowgraph";

/** A stored token that could not be read back. */
export class TokenDecryptError extends Error {
  constructor() {
    // Says nothing about why. The reasons are "wrong key" and "tampered
    // with", and neither is something to describe to whoever is asking.
    super("Stored token could not be decrypted");
    this.name = "TokenDecryptError";
  }
}

export class TokenCipher {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = Buffer.from(hkdfSync("sha256", secret, KEY_SALT, KEY_INFO, 32));
  }

  encrypt(plaintext: string): string {
    // A fresh nonce per message: GCM is broken outright by a repeated one.
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

    return [FORMAT, encode(nonce), encode(cipher.getAuthTag()), encode(body)].join(".");
  }

  /** Throws `TokenDecryptError` if the value is malformed, altered, or from another key. */
  decrypt(ciphertext: string): string {
    const [format, nonce, tag, body, ...rest] = ciphertext.split(".");
    if (
      format !== FORMAT ||
      nonce === undefined ||
      tag === undefined ||
      body === undefined ||
      rest.length > 0
    ) {
      throw new TokenDecryptError();
    }

    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, decode(nonce));
      decipher.setAuthTag(decode(tag));
      return Buffer.concat([decipher.update(decode(body)), decipher.final()]).toString("utf8");
    } catch {
      throw new TokenDecryptError();
    }
  }
}

function encode(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function decode(text: string): Buffer {
  return Buffer.from(text, "base64url");
}
