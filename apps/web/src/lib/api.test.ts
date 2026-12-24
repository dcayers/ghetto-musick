import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, api, getSession, signOut, updateTrack } from "./api.js";

/*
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
  vi.restoreAllMocks();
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

describe("updateTrack", () => {
  const answer = (status: number, body: { data?: unknown; error?: unknown }) =>
    vi
      .spyOn(api, "PATCH")
      .mockResolvedValue({ ...body, response: new Response(null, { status }) } as never);

  it("sends what it is given and nothing else", async () => {
    const patch = answer(200, { data: { id: "t1", bpm: 128 } });

    await expect(updateTrack("t1", { bpm: 128 })).resolves.toEqual({ id: "t1", bpm: 128 });
    expect(patch).toHaveBeenCalledWith("/v1/tracks/{trackId}", {
      params: { path: { trackId: "t1" } },
      body: { bpm: 128 },
    });
  });

  it("gives the reasons for a refusal, not that there was one", async () => {
    answer(400, {
      error: {
        statusCode: 400,
        message: "Validation failed for body",
        details: {
          errors: [
            { path: "bpm", message: "A tempo is between 40 and 250 BPM" },
            { path: "keySignature", message: "Expected Camelot notation, e.g. 8A or 12B" },
          ],
        },
      },
    });

    await expect(updateTrack("t1", { bpm: 300, keySignature: "Am" })).rejects.toMatchObject({
      status: 400,
      message:
        "A tempo is between 40 and 250 BPM. Expected Camelot notation, e.g. 8A or 12B.",
    });
  });

  it("gives the server's message when it has no reasons beside it", async () => {
    answer(404, { error: { statusCode: 404, message: "Track not found" } });

    await expect(updateTrack("t1", { bpm: 128 })).rejects.toThrow(/^Track not found$/);
  });

  it("has words of its own for an answer with none", async () => {
    answer(502, { error: "" });
    await expect(updateTrack("t1", { bpm: 128 })).rejects.toThrow("The song could not be saved.");

    answer(502, { error: {} });
    await expect(updateTrack("t1", { bpm: 128 }, "No luck.")).rejects.toThrow("No luck.");
  });
});
