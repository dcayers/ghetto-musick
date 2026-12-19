import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, getSession, signOut } from "./api.js";

/**
 * The two better-auth calls the account menu makes.
 *
 * Both are plain fetches rather than generated-client calls (the auth routes
 * are not in openapi.json), so nothing else checks their wire handling.
 */

function respond(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async () =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getSession", () => {
  it("returns the signed-in user's name and email", async () => {
    respond(200, {
      session: { id: "s1" },
      user: { id: "u1", name: "Ada", email: "ada@example.test" },
    });

    await expect(getSession()).resolves.toEqual({ name: "Ada", email: "ada@example.test" });
  });

  it("returns null when better-auth answers 200 with no session", async () => {
    // better-auth's own shape for "nobody is signed in" — a value, not a 401.
    respond(200, null);

    await expect(getSession()).resolves.toBeNull();
  });

  it("keeps the email when the account has no name", async () => {
    respond(200, { user: { email: "anon@example.test" } });

    await expect(getSession()).resolves.toEqual({ name: "", email: "anon@example.test" });
  });

  it("throws on a server failure rather than reporting nobody signed in", async () => {
    respond(500, { message: "boom" });

    await expect(getSession()).rejects.toBeInstanceOf(ApiError);
  });
});

describe("signOut", () => {
  it("posts to better-auth's sign-out route with the session cookie", async () => {
    const fetchMock = respond(200, { success: true });

    await signOut();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/sign-out",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
  });

  it("resolves when the session is already gone", async () => {
    respond(401, { message: "Unauthorized" });

    await expect(signOut()).resolves.toBeUndefined();
  });

  it("throws when the server refuses, because the cookie is still live", async () => {
    // 403 is what a missing or untrusted Origin produces (ADR-0004): the
    // session survives, and the caller must not pretend it did not.
    respond(403, { message: "Invalid origin" });

    await expect(signOut()).rejects.toMatchObject({ status: 403, message: "Invalid origin" });
  });
});
