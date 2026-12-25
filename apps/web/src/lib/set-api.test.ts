import { afterEach, describe, expect, it, vi } from "vitest";

import { mayBeDone } from "../state/workspace.js";
import { SetEditsError, applySetEdits } from "./set-api.js";

/*
 * What is made of the answers to a list of edits. Only one that says why it was
 * turned down is a "no": after any other the list can have been done, and one
 * that was done and is taken for refused is taken off the screen.
 */

// The client takes both when it is made, which is when it is imported.
const fetch = vi.hoisted(() => {
  const stub = vi.fn();
  vi.stubGlobal("fetch", stub);
  vi.stubEnv("VITE_API_URL", "http://api.test");
  return stub;
});

const answer = (body: string, status: number) =>
  fetch.mockResolvedValueOnce(
    new Response(body, { status, headers: { "content-type": "application/json" } }),
  );
const failure = () =>
  applySetEdits("s1", "key-1", [{ op: "removeItem", itemId: "i1" }]).then(
    () => null,
    (error: unknown) => error,
  );

afterEach(() => {
  expect(fetch).toHaveBeenCalled();
  fetch.mockReset();
});

describe("an answer to a list of edits", () => {
  it.each([
    ["a 200 that was cut short", '{"set":{"id"', 200],
    ["an empty 200", "", 200],
    ["a gateway's page", "<html>Bad gateway</html>", 502],
    ["a 4xx that nobody gives a reason for", "<html>Request timeout</html>", 408],
    ["an empty 4xx", "", 409],
  ])("leaves open whether it was done after %s", async (_what, body, status) => {
    answer(body, status);
    expect(mayBeDone(await failure())).toBe(true);
  });

  it("leaves it open when the connection breaks", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(mayBeDone(await failure())).toBe(true);
  });

  it("is a no when it says why", async () => {
    const details = { index: 0, field: "itemId", current: null };
    answer(JSON.stringify({ message: "It has changed.", code: "changed", details }), 409);
    const error = await failure();
    expect(mayBeDone(error)).toBe(false);
    expect(error).toBeInstanceOf(SetEditsError);
    expect(error).toMatchObject({ message: "It has changed.", code: "changed", ...details });

    answer(JSON.stringify({ message: "Sign in to continue." }), 401);
    expect(mayBeDone(await failure())).toBe(false);
  });
});
