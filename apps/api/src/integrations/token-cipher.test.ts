import { describe, expect, it } from "vitest";

import { TokenCipher, TokenDecryptError } from "./token-cipher.js";

/**
 * What is being guaranteed is narrow and worth stating: a copy of the
 * database does not contain a usable token (plan §7.2), and a stored value
 * that has been altered or was written under another key is refused instead
 * of being decrypted into something plausible.
 */

const SECRET = "a-test-secret-that-is-at-least-32-characters";

describe("TokenCipher", () => {
  it("returns the token it was given", () => {
    const cipher = new TokenCipher(SECRET);

    expect(cipher.decrypt(cipher.encrypt("BQC4-access-token"))).toBe("BQC4-access-token");
  });

  it("does not store the token in a readable form", () => {
    const stored = new TokenCipher(SECRET).encrypt("BQC4-access-token");

    expect(stored).not.toContain("BQC4-access-token");
    // base64 of the plaintext would pass the check above and still be the
    // token to anyone who looked twice.
    expect(stored).not.toContain(Buffer.from("BQC4-access-token").toString("base64url"));
  });

  it("encrypts the same token differently each time", () => {
    // Otherwise two rows holding one token would be visibly the same token,
    // and a repeated GCM nonce is the one mistake the mode does not forgive.
    const cipher = new TokenCipher(SECRET);

    expect(cipher.encrypt("same")).not.toBe(cipher.encrypt("same"));
  });

  it("refuses a value written under a different secret", () => {
    const stored = new TokenCipher(SECRET).encrypt("token");
    const other = new TokenCipher("another-secret-that-is-also-32-characters-long");

    expect(() => other.decrypt(stored)).toThrow(TokenDecryptError);
  });

  it("refuses a value that has been altered", () => {
    const cipher = new TokenCipher(SECRET);
    const [format, nonce, tag, body] = cipher.encrypt("token").split(".");
    const flipped = body?.startsWith("A") ? `B${body.slice(1)}` : `A${body?.slice(1)}`;

    expect(() => cipher.decrypt([format, nonce, tag, flipped].join("."))).toThrow(
      TokenDecryptError,
    );
  });

  it.each(["", "not-a-token", "v1.only.three", "v2.a.b.c", "v1.a.b.c.d"])(
    "refuses the malformed value %j",
    (value) => {
      expect(() => new TokenCipher(SECRET).decrypt(value)).toThrow(TokenDecryptError);
    },
  );

  it("says nothing about the token when it refuses", () => {
    const cipher = new TokenCipher(SECRET);
    const stored = cipher.encrypt("super-secret-token");

    try {
      new TokenCipher("another-secret-that-is-also-32-characters-long").decrypt(stored);
      expect.unreachable("decrypting under the wrong key should throw");
    } catch (error) {
      expect(String(error)).not.toContain("super-secret-token");
      expect(String(error)).not.toContain(stored);
    }
  });
});
