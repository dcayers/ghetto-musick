import { test, expect, type BrowserContext, type Page, type Route } from "@playwright/test";

/**
 * Importing from Spotify, as a person meets it — ADR-0013.
 *
 * **No request in this file reaches Spotify.** The browser's trip to
 * `accounts.spotify.com` is answered by a stub page, and the API under test
 * has a client id that belongs to nobody (`global-setup.ts`).
 *
 * That splits the journey in two, and the tests say which half they are in:
 *
 * - **Up to the consent screen and back from a refusal is real.** The API
 *   builds the authorize address, remembers the attempt, and handles the
 *   callback; the browser really crosses from `localhost` to `127.0.0.1` and
 *   back, which is the host split the design had to work around.
 * - **A connected account is played by the test.** Reaching one for real needs
 *   Spotify to issue a token. So the browser's calls to FlowGraph's own
 *   Spotify routes are answered here, with the shapes the contract defines.
 *   The import logic behind those routes is covered against a fake Spotify
 *   and real Postgres in `spotify.integration.test.ts`; what these steps add
 *   is that the dialog shows a DJ the right thing in each state.
 * - **Playback is real up to the edge of Spotify** (ADR-0014). The track is a
 *   real row, read by the real Serato import from the fixture library, which
 *   records its streaming entries by Spotify id as Serato does. Only the
 *   three player routes are answered here, because behind them is a Spotify
 *   app that this run does not have.
 */

/** The fixture library's first streaming entry, and the id it is stored under. */
const STREAMING = { title: "Innerbloom", spotifyId: "fixtureSpotifyId1" };
const DEVICE = { name: "Ada's MacBook", type: "Computer", isActive: true };
const PLAYBACK_SCOPES = ["user-modify-playback-state", "user-read-playback-state"];

/** A one-pixel PNG, standing in for cover art so none is fetched from Spotify. */
const ONE_PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const ACCOUNT = {
  name: "Spotify Planner",
  email: `e2e-spotify-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

const API_ORIGIN = "http://127.0.0.1:4310";
const CALLBACK = `${API_ORIGIN}/v1/integrations/spotify/callback`;

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/];

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const CONNECTED = {
  configured: true,
  connected: true,
  needsReconnect: false,
  displayName: "Ada Vale",
  scopes: ["playlist-read-private", "playlist-read-collaborative", "user-library-read"],
  connectedAt: "2026-12-24T12:00:00.000Z",
  expiresAt: "2027-06-22T12:00:00.000Z",
};

test.describe.configure({ mode: "serial" });

test.describe("importing from Spotify", () => {
  let context: BrowserContext;
  let page: Page;
  const consoleErrors: string[] = [];
  let state = "";

  const dialog = () => page.getByRole("dialog", { name: "Import from Spotify" });
  const openDialog = () =>
    page.getByRole("button", { name: /^import from spotify$/i }).first().click();
  const closeDialog = async () => {
    await dialog().getByRole("button", { name: "Close" }).click();
    await expect(dialog()).toBeHidden();
  };

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();

    // Nothing here may reach Spotify. A stub consent page stands in for it,
    // and any other Spotify address is refused outright.
    await context.route(/^https:\/\/[a-z.]*spotify\.com\//, (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "accounts.spotify.com" && url.pathname === "/authorize") {
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<title>Stub</title><h1>Spotify consent (stub)</h1>",
        });
      }
      return route.abort();
    });
    // Cover art is served from Spotify's image CDN, which is not spotify.com.
    await context.route(/^https:\/\/[a-z0-9.-]*(scdn\.co|spotifycdn\.com)\//, (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: ONE_PIXEL }),
    );

    page = await context.newPage();
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !EXPECTED_CONSOLE_NOISE.some((p) => p.test(text))) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
  });

  test.afterAll(async () => {
    await context.close();
  });

  test("Spotify is offered beside Serato, and says what it will and will not bring", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByRole("button", { name: /create a graph/i }).click();

    await expect(page.getByRole("button", { name: /^import from serato$/i }).first()).toBeVisible();
    await openDialog();

    // Said before anything is imported: the reason a DJ would be surprised.
    await expect(dialog()).toContainText("Spotify does not share tempo or key");
    await expect(dialog().getByRole("button", { name: "Connect Spotify" })).toBeVisible();
  });

  test("no page from elsewhere can read a key for Spotify, or the reason there is none", async () => {
    const path = "/v1/integrations/spotify/player/tab/token";
    // Spotify is not connected here, and that much is only said to the session.
    const own = await page.request.post(path);
    expect(own.status()).toBe(409);
    for (const origin of ["https://example.com", "http://localhost:9999", "null"]) {
      // By way of the web server, which the session's cookie is for, and to the API itself.
      for (const address of [path, new URL(path, CALLBACK).toString()]) {
        const answer = await page.request.post(address, { headers: { origin } });
        // A browser shows a page an answer that was asked for with cookies only with this.
        expect(answer.headers()["access-control-allow-credentials"]).toBeUndefined();
      }
      const direct = await page.request.post(new URL(path, CALLBACK).toString(), {
        headers: { origin },
      });
      expect(direct.status()).toBe(401);
      expect(direct.headers()["access-control-allow-origin"]).toBeUndefined();
    }
  });

  test("connecting leaves for Spotify with a PKCE challenge and no secret", async () => {
    await dialog().getByRole("button", { name: "Connect Spotify" }).click();
    await page.waitForURL(/^https:\/\/accounts\.spotify\.com\/authorize\?/);

    const params = new URL(page.url()).searchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("e2e-client-id");
    // The API's own address, on the loopback IP Spotify insists on.
    expect(params.get("redirect_uri")).toBe(CALLBACK);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Reading for the import, the two that let Play use Spotify, and the three
    // that let it play in this tab. Nothing that can change a playlist or the library.
    expect(params.get("scope")?.split(" ").sort()).toEqual([
      "playlist-read-collaborative",
      "playlist-read-private",
      "streaming",
      "user-library-read",
      "user-modify-playback-state",
      "user-read-email",
      "user-read-playback-state",
      "user-read-private",
    ]);
    expect(params.has("client_secret")).toBe(false);

    state = params.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(43);
  });

  test("declining on Spotify comes back to the app with a plain message", async () => {
    // Exactly what Spotify's redirect does when the user presses Cancel.
    await page.goto(`${CALLBACK}?state=${encodeURIComponent(state)}&error=access_denied`);

    // Back on the web app's own origin, signed in, with the outcome taken out
    // of the address so a reload does not announce it again.
    await expect(
      page.getByText("Spotify was not connected — access was declined.").first(),
    ).toBeVisible();
    await expect(page).toHaveURL("http://localhost:3310/");
    await expect(dialog().getByRole("button", { name: "Connect Spotify" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("button", { name: /^import from spotify$/i }).first()).toBeVisible();
    await expect(page.getByText("Spotify was not connected")).toHaveCount(0);
  });

  test("a callback cannot be replayed, and cannot make the app say anything else", async () => {
    // The state was spent by the refusal. Replaying it with a code gets the
    // fixed "expired" sentence and connects nothing.
    await page.goto(`${CALLBACK}?state=${encodeURIComponent(state)}&code=replayed`);
    await expect(
      page.getByText(/Connecting to Spotify took too long or was started somewhere else/).first(),
    ).toBeVisible();
    await expect(dialog().getByRole("button", { name: "Connect Spotify" })).toBeVisible();
    await closeDialog();

    // The address bar is something anyone can hand you. An outcome the app
    // does not know is removed and shown nowhere.
    await page.goto("/?spotify=%3Cb%3Eowned%3C%2Fb%3E");
    await expect(page.getByRole("button", { name: /^import from spotify$/i }).first()).toBeVisible();
    await expect(page).toHaveURL("http://localhost:3310/");
    await expect(page.getByText("owned")).toHaveCount(0);
    await expect(dialog()).toBeHidden();
  });

  test("the address bar cannot claim a connection the API does not have", async () => {
    // Tablet width, where the library is a closed drawer and so not mounted:
    // the return from Spotify has to be met by the shell, not by the panel
    // the button lives in.
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto("/?spotify=connected");

    await expect(page.getByText("Spotify could not be connected. Try again.").first()).toBeVisible();
    await expect(page.getByText("Spotify is connected")).toHaveCount(0);
    await expect(dialog().getByRole("button", { name: "Connect Spotify" })).toBeVisible();
    await expect(page).toHaveURL("http://localhost:3310/");

    await closeDialog();
    await page.setViewportSize({ width: 1400, height: 900 });
  });

  test("a connected account lists its playlists and imports one", async () => {
    // From here FlowGraph's Spotify routes are answered by the test.
    const imported: unknown[] = [];
    await page.route(/\/v1\/integrations\/spotify$/, (route) => json(route, 200, CONNECTED));
    await page.route(/\/v1\/integrations\/spotify\/playlists/, (route) =>
      json(route, 200, {
        items: [
          {
            id: "37i9dQZF1DXcBWIGoYBM5M",
            name: "Warm Up",
            ownerName: "Ada Vale",
            trackCount: 42,
            collaborative: false,
            url: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
          },
          {
            id: "5ABHKGoOzxkaa28ttQV9sE",
            name: "Peak Time",
            ownerName: null,
            trackCount: null,
            collaborative: true,
            url: null,
          },
        ],
        total: 2,
        nextOffset: null,
      }),
    );
    await page.route(/\/v1\/imports\/spotify-playlist$/, (route) => {
      imported.push(route.request().postDataJSON());
      return json(route, 201, {
        run: {
          id: "0193f0a0-0000-7000-8000-000000000001",
          source: "spotify",
          root: "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M",
          status: "SUCCEEDED",
          tracksSeen: 42,
          tracksCreated: 40,
          tracksUpdated: 1,
          filesMissing: 0,
          streamingSeen: 42,
          error: null,
          startedAt: "2026-12-24T12:00:00.000Z",
          finishedAt: "2026-12-24T12:00:04.000Z",
        },
        unchanged: 1,
        skipped: 0,
        unavailable: 0,
      });
    });

    // Arriving as Spotify's redirect leaves the browser: connected, and the
    // API agrees, so this time the announcement is the good one.
    await page.goto("/?spotify=connected");
    await expect(
      page.getByText("Spotify is connected. Choose a playlist to import.").first(),
    ).toBeVisible();

    await expect(dialog()).toContainText("Connected as Ada Vale");
    const rows = dialog().getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("Liked Songs");
    await expect(rows.nth(1)).toContainText("Warm Up");
    await expect(rows.nth(1)).toContainText("Ada Vale · 42 tracks");
    // Unknown size is left out, never shown as zero.
    await expect(rows.nth(2)).toContainText("Peak Time");
    await expect(rows.nth(2)).toContainText("collaborative");
    await expect(rows.nth(2)).not.toContainText("0 tracks");

    // Spotify's content links back to Spotify.
    await expect(dialog().getByRole("link", { name: "Open Warm Up in Spotify" })).toHaveAttribute(
      "href",
      "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
    );

    await dialog().getByRole("button", { name: "Import Warm Up" }).click();

    await expect(dialog().getByRole("status")).toHaveText(
      "Read 42 tracks from Warm Up — 40 added, 1 updated, 1 already here.",
    );
    expect(imported).toEqual([{ playlistId: "37i9dQZF1DXcBWIGoYBM5M" }]);

    // The library panel is unmounted and remounted by a change of layout. The
    // dialog, and the result in it, are not the panel's to take with it.
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(dialog().getByRole("status")).toContainText("Read 42 tracks from Warm Up");
    await page.setViewportSize({ width: 1400, height: 900 });
    await closeDialog();
  });

  test("a failed import says so in the dialog and does not claim success", async () => {
    await page.unroute(/\/v1\/imports\/spotify-playlist$/);
    await page.route(/\/v1\/imports\/spotify-playlist$/, (route) =>
      json(route, 404, {
        statusCode: 404,
        message: "Spotify has no such playlist, or it is not readable from this account",
      }),
    );

    await openDialog();
    await dialog().getByRole("button", { name: "Import Peak Time" }).click();

    await expect(dialog().getByRole("alert")).toContainText("Spotify has no such playlist");
    await expect(dialog().getByRole("status")).toHaveCount(0);
    // And the dialog is still usable: the row is back to offering an import.
    await expect(dialog().getByRole("button", { name: "Import Peak Time" })).toBeEnabled();
    await closeDialog();
  });

  test("a connection made only for imports offers to allow playback", async () => {
    // `CONNECTED` is what every connection made before Play could use Spotify
    // looks like: the three read scopes and nothing else.
    await openDialog();

    await expect(dialog()).toContainText("This connection can import but not play");
    await expect(dialog().getByRole("button", { name: "Allow playback" })).toBeVisible();
    // Importing is untouched by it.
    await expect(dialog().getByRole("button", { name: "Import Warm Up" })).toBeEnabled();
    await closeDialog();
  });

  test("a Spotify track cannot be played until playback is allowed, and Play says why", async () => {
    // Real tracks, from the fixture library through the real import.
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();
    await page.getByText(STREAMING.title, { exact: false }).first().click();
    await page
      .getByRole("button", { name: new RegExp(`add ${STREAMING.title}.*to the set`, "i") })
      .click();
    await expect(page.getByText(/^1 track ·/)).toBeVisible();

    // The connection is still the import-only one. Play's name says so, and
    // it stays pressable: a greyed-out button could not show why.
    await page.reload();
    const sent: string[] = [];
    page.on("request", (request) => {
      if (/\/v1\/integrations\/spotify\/player/.test(request.url())) sent.push(request.url());
    });
    await page
      .getByRole("button", { name: "Play — Spotify has to be connected again to allow playback" })
      .click();

    await expect(
      page
        .getByText(
          "Spotify has to be connected again to allow playback. Open Import from Spotify, in the library, to connect it.",
        )
        .first(),
    ).toBeVisible();
    // Nothing started, and Spotify was not asked to do anything.
    await expect(page.getByRole("region", { name: "Playback" })).toBeHidden();
    expect(sent).toEqual([]);
  });

  test("Play has the Spotify app play the track, and says the sound is Spotify's", async () => {
    const commands: Array<{ what: string; body: unknown }> = [];
    let startedAt = Date.now();
    // Every request for a track's audio file, which is how a deck loads one.
    const audioRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/v1\/tracks\/[^/]+\/audio/.test(request.url())) audioRequests.push(request.url());
    });

    await page.unroute(/\/v1\/integrations\/spotify$/);
    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, 200, { ...CONNECTED, scopes: [...CONNECTED.scopes, ...PLAYBACK_SCOPES] }),
    );
    await page.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) => {
      commands.push({ what: "play", body: route.request().postDataJSON() });
      startedAt = Date.now();
      return json(route, 200, {
        spotifyId: STREAMING.spotifyId,
        url: `https://open.spotify.com/track/${STREAMING.spotifyId}`,
        device: DEVICE,
      });
    });
    await page.route(/\/v1\/integrations\/spotify\/player\/pause$/, (route) => {
      commands.push({ what: "pause", body: null });
      return route.fulfill({ status: 204 });
    });
    await page.route(/\/v1\/integrations\/spotify\/player$/, (route) =>
      json(route, 200, {
        device: DEVICE,
        isPlaying: true,
        // Keeping time with the wall clock, as a real player would.
        progressMs: Date.now() - startedAt,
        item: {
          spotifyId: STREAMING.spotifyId,
          title: "Innerbloom",
          artist: "RÜFÜS DU SOL",
          album: "Bloom",
          durationMs: 308_000,
          artworkUrl: "https://i.scdn.co/image/e2e-cover",
          url: `https://open.spotify.com/track/${STREAMING.spotifyId}`,
        },
      }),
    );

    await page.reload();
    await page.getByRole("button", { name: "Play set" }).click();

    // One command, naming FlowGraph's own track, from the top.
    await expect.poll(() => commands.length).toBe(1);
    expect(commands[0]).toEqual({
      what: "play",
      body: {
        trackId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        positionMs: 0,
        startedBy: "press",
      },
    });

    const strip = page.getByRole("region", { name: "Playback" });
    await expect(strip).toContainText(STREAMING.title);

    // Spotify's policy asks for these whenever its audio is on: that it is
    // Spotify's, a link back to the track, and its cover art.
    const credit = strip.getByRole("link", { name: /is playing on Spotify · Ada's MacBook/ });
    await expect(credit).toHaveAttribute(
      "href",
      `https://open.spotify.com/track/${STREAMING.spotifyId}`,
    );
    await expect(credit).toHaveAttribute("target", "_blank");
    // The art arrives with the first look at what Spotify is doing.
    await expect(strip.locator('img[src="https://i.scdn.co/image/e2e-cover"]')).toBeVisible();

    // A phone-width window has no room for all that beside the controls. It
    // wraps onto a row of its own: nothing Spotify asks for is dropped, and
    // Stop is not pushed off the screen.
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(strip.getByText(STREAMING.title)).toBeInViewport({ ratio: 1 });
    await expect(credit).toBeInViewport({ ratio: 1 });
    await expect(strip.locator('img[src="https://i.scdn.co/image/e2e-cover"]')).toBeInViewport({
      ratio: 1,
    });
    await expect(strip.getByRole("button", { name: "Stop playback" })).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1400, height: 900 });

    // The browser makes no sound of its own for a Spotify track: no deck
    // asked the API for audio.
    expect(audioRequests).toEqual([]);

    await strip.getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => commands.map((command) => command.what)).toEqual(["play", "pause"]);

    // Resuming tells Spotify where the set is, not just to carry on.
    await strip.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => commands.length).toBe(3);
    expect(commands[2]!.what).toBe("play");
    expect((commands[2]!.body as { positionMs: number }).positionMs).toBeGreaterThan(0);

    await strip.getByRole("button", { name: "Stop playback" }).click();
    await expect(strip).toBeHidden();
    await expect.poll(() => commands[commands.length - 1]!.what).toBe("pause");
  });

  test("when Spotify cannot play, the transport holds and passes on what to do", async () => {
    await page.unroute(/\/v1\/integrations\/spotify\/player\/play$/);
    await page.route(/\/v1\/integrations\/spotify\/player\/play$/, (route) =>
      json(route, 409, {
        statusCode: 409,
        message:
          "Spotify is not open anywhere on this account. Open Spotify on this computer or on a phone, then press Play again.",
        error: "Conflict",
        timestamp: "2026-12-24T12:00:00.000Z",
        path: "/v1/integrations/spotify/player/play",
        requestId: "e2e",
      }),
    );

    await page.getByRole("button", { name: "Play set" }).click();

    await expect(
      page
        .getByText("Spotify is not open anywhere on this account. Open Spotify on this computer")
        .first(),
    ).toBeVisible();
    // Held, not stopped: Play resumes from here once Spotify is open.
    const strip = page.getByRole("region", { name: "Playback" });
    await expect(strip.getByRole("button", { name: "Play", exact: true })).toBeVisible();
    await strip.getByRole("button", { name: "Stop playback" }).click();
    await expect(strip).toBeHidden();
  });

  test("a connection that has ended offers to connect again", async () => {
    await page.unroute(/\/v1\/integrations\/spotify$/);
    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, 200, { ...CONNECTED, needsReconnect: true }),
    );

    await openDialog();

    await expect(dialog()).toContainText("access to Ada Vale has ended");
    await expect(dialog().getByRole("button", { name: "Connect again" })).toBeVisible();
    await expect(dialog().getByRole("button", { name: "Disconnect" })).toBeVisible();
    await expect(dialog().getByRole("listitem")).toHaveCount(0);
    await closeDialog();
  });

  test("an install with no Spotify app says how to set one up", async () => {
    await page.unroute(/\/v1\/integrations\/spotify$/);
    await page.route(/\/v1\/integrations\/spotify$/, (route) =>
      json(route, 200, {
        configured: false,
        connected: false,
        needsReconnect: false,
        displayName: null,
        scopes: [],
        connectedAt: null,
        expiresAt: null,
      }),
    );

    await openDialog();

    await expect(dialog()).toContainText("Spotify is not set up on this install yet");
    await expect(dialog()).toContainText("SPOTIFY_CLIENT_ID");
    await expect(dialog().getByRole("button", { name: /connect/i })).toHaveCount(0);
    await closeDialog();
  });

  test("the journey produced no unexpected console errors", () => {
    // The 404 above is the browser's own line for a response this file sent
    // on purpose; that it was handled is asserted where it happened.
    // Likewise the 409 from the player, sent to show what a refusal looks like.
    expect(
      consoleErrors.filter((text) => !/40[49] \((Not Found|Conflict)\)/.test(text)),
    ).toEqual([]);
  });
});
