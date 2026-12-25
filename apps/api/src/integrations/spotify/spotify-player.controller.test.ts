import "reflect-metadata";
import { describe, expect, it } from "vitest";
import {
  spotifyPlayerConflictSchema,
  spotifyPlayerUnavailableSchema,
  type StartSpotifyPlaybackInput,
} from "@flowgraph/contracts";

import { NoWorkspaceError, UnauthenticatedError } from "../../auth/workspace-context.js";
import { SpotifyNoDeviceError, SpotifyRateLimitedError } from "./spotify-api.js";
import {
  SpotifyNotConnectedError,
  SpotifyTabPermissionError,
} from "./spotify-connection.service.js";
import {
  PlaybackTrackNotFoundError,
  SpotifyDeviceProblemError,
  SpotifyPlaybackPermissionError,
} from "./spotify-playback.service.js";
import { SpotifyPlayerController } from "./spotify-player.controller.js";

/**
 * The player routes' HTTP binding: who may call, and what each failure
 * becomes.
 *
 * The controller is a class, so it is called as one, with the two things it
 * is normally injected with handed to it directly. That is enough to pin the
 * two things only this file decides: that nothing reaches the service without
 * a session and a workspace, and that a failure leaves as the status
 * `spotify-http-errors.ts` chose and with nothing else attached.
 */

type Request = Parameters<SpotifyPlayerController["state"]>[0];
type Reply = Parameters<SpotifyPlayerController["tabToken"]>[2];

const TRACK = "0190a0a0-0000-7000-8000-000000000001";
const DEVICE_REF = "abcdefghijklmnopqrstuv";

function setup(session: "signed-in" | "signed-out" | "no-workspace" = "signed-in") {
  const calls: string[] = [];
  let failure: Error | null = null;

  const playback = {
    state: async (workspaceId: string) => {
      calls.push(`state:${workspaceId}`);
      if (failure) throw failure;
      return { device: null, isPlaying: false, progressMs: null, item: null };
    },
    devices: async (workspaceId: string) => {
      calls.push(`devices:${workspaceId}`);
      if (failure) throw failure;
      return { devices: [], defaultRef: null };
    },
    play: async (workspaceId: string, input: StartSpotifyPlaybackInput) => {
      const on = input.deviceRef === undefined ? "" : `→${input.deviceRef}`;
      calls.push(`play:${workspaceId}:${input.trackId}@${input.positionMs}${on}`);
      if (failure) throw failure;
      return {
        spotifyId: "56GaYWGPrKJt6e6SGKKiUD",
        url: "https://open.spotify.com/track/56GaYWGPrKJt6e6SGKKiUD",
        device: { ref: DEVICE_REF, name: "Studio Mac", type: "Computer", isActive: true },
      };
    },
    pause: async (workspaceId: string) => {
      calls.push(`pause:${workspaceId}`);
      if (failure) throw failure;
    },
    openTab: async (workspaceId: string, userId: string, deviceId: string) => {
      calls.push(`tab:${workspaceId}:${userId}:${deviceId}`);
      if (failure) throw failure;
      return { ref: DEVICE_REF };
    },
    tabToken: async (workspaceId: string, userId: string, isFresh: boolean) => {
      calls.push(`token:${workspaceId}:${userId}${isFresh ? ":fresh" : ""}`);
      if (failure) throw failure;
      return { accessToken: "a-key" };
    },
  };

  const workspaces = {
    resolve: async () => {
      if (session === "signed-out") throw new UnauthenticatedError();
      if (session === "no-workspace") throw new NoWorkspaceError("user-1");
      return { userId: "user-1", workspaceId: "workspace-1", role: "OWNER" };
    },
  };

  const controller = new SpotifyPlayerController();
  Object.assign(controller, { playback, workspaces });

  const request = { headers: {} } as unknown as Request;
  /** What was sent, and with which headers. */
  const answer: { headers: Record<string, string>; body: unknown } = { headers: {}, body: null };
  const reply = {
    header(name: string, value: string) {
      answer.headers[name] = value;
      return reply;
    },
    send(body: unknown) {
      answer.body = body;
      return reply;
    },
  } as unknown as Reply;
  const every = [
    () => controller.state(request),
    () => controller.devices({ fresh: false }, request),
    () => controller.play({ trackId: TRACK, positionMs: 0 }, request),
    () => controller.pause(request),
    () => controller.openTab({ deviceId: "tab-id" }, request),
    () => controller.tabToken({ fresh: false }, request, reply),
  ];

  return {
    controller,
    request,
    reply,
    answer,
    calls,
    every,
    failWith: (error: Error) => {
      failure = error;
    },
  };
}

/** The status and body an exception would be sent as. */
const sent = (error: unknown) => {
  const exception = error as { getStatus(): number; getResponse(): unknown };
  return { status: exception.getStatus(), body: exception.getResponse() };
};

describe("Spotify player routes", () => {
  it("answers 401 without a session, and does nothing", async () => {
    const { every, calls } = setup("signed-out");

    for (const call of every) {
      const failure = await call().catch((error: unknown) => error);

      expect(sent(failure).status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it("answers 403 for an account with no workspace, and does nothing", async () => {
    const { every, calls } = setup("no-workspace");

    for (const call of every) {
      const failure = await call().catch((error: unknown) => error);

      expect(sent(failure).status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("acts in the session's workspace, which the caller does not choose", async () => {
    const { controller, request, calls } = setup();

    await controller.state(request);
    await controller.devices({ fresh: false }, request);
    const started = await controller.play(
      { trackId: TRACK, positionMs: 42_000, deviceRef: DEVICE_REF },
      request,
    );
    const paused = await controller.pause(request);

    expect(calls).toEqual([
      "state:workspace-1",
      "devices:workspace-1",
      `play:workspace-1:${TRACK}@42000→${DEVICE_REF}`,
      "pause:workspace-1",
    ]);
    expect(started.device.name).toBe("Studio Mac");
    // 204: there is nothing to say.
    expect(paused).toBeUndefined();
  });

  it.each<[string, Error, number]>([
    ["a track that is not in the workspace", new PlaybackTrackNotFoundError(), 404],
    ["no Spotify connection", new SpotifyNotConnectedError(), 409],
    ["no permission to control playback", new SpotifyPlaybackPermissionError(), 409],
    ["no permission to play in the browser", new SpotifyTabPermissionError(false), 409],
    ["no Spotify open", new SpotifyDeviceProblemError("no-device", [], false), 409],
    ["a read with no device", new SpotifyNoDeviceError(), 409],
    ["a rate limit", new SpotifyRateLimitedError(30, false), 503],
  ])("answers %s with the agreed status", async (_name, error, status) => {
    const { controller, request, failWith } = setup();
    failWith(error);

    const failure = await controller
      .play({ trackId: TRACK, positionMs: 0 }, request)
      .catch((thrown: unknown) => thrown);

    expect(sent(failure).status).toBe(status);
  });

  it("gives the key to the session's user, and to no cache", async () => {
    const { controller, request, reply, answer, calls } = setup();

    await controller.tabToken({ fresh: false }, request, reply);
    await controller.tabToken({ fresh: true }, request, reply);

    expect(calls).toEqual(["token:workspace-1:user-1", "token:workspace-1:user-1:fresh"]);
    expect(answer).toEqual({
      headers: { "cache-control": "no-store" },
      body: { accessToken: "a-key" },
    });
  });

  it("sends the reason and the devices beside the sentence, as the contract has them", async () => {
    const { controller, request, failWith } = setup();
    const car = {
      ref: DEVICE_REF,
      name: "Car",
      type: "Automobile",
      isActive: true,
      isControllable: false,
    };
    failWith(new SpotifyDeviceProblemError("device-unusable", [car], false));

    const failure = await controller
      .play({ trackId: TRACK, positionMs: 0 }, request)
      .catch((thrown: unknown) => thrown);

    // The error handler adds these two to every body.
    const body = { ...(sent(failure).body as object), path: "/play", requestId: "1" };
    expect(spotifyPlayerConflictSchema.parse(body)).toMatchObject({
      statusCode: 409,
      code: "device-unusable",
      details: { devices: [car] },
    });
  });

  it("sends how long Spotify said to wait, as the contract has it", async () => {
    const { every, failWith } = setup();
    failWith(new SpotifyRateLimitedError(120, false));

    for (const call of every) {
      const failure = await call().catch((thrown: unknown) => thrown);
      const body = { ...(sent(failure).body as object), path: "/player", requestId: "1" };
      expect(spotifyPlayerUnavailableSchema.parse(body)).toMatchObject({
        statusCode: 503,
        details: { retryAfterSeconds: 120 },
      });
    }
  });

  it("does not dress up a failure it has no status for", async () => {
    // A bug is a 500 from the error handler, not a 409 with a stack in it.
    const { controller, request, failWith } = setup();
    const bug = new TypeError("undefined is not a function");
    failWith(bug);

    await expect(controller.state(request)).rejects.toBe(bug);
  });
});
