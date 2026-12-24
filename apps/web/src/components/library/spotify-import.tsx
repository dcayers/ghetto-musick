import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ListMusic } from "lucide-react";

import { listAllTracks } from "../../lib/api.js";
import { adaptTrack } from "../../lib/adapt.js";
import {
  SPOTIFY_OUTCOME_MESSAGE,
  beginSpotifyAuthorization,
  describeSpotifyImport,
  disconnectSpotify,
  getSpotifyConnection,
  grantsSpotifyPlayback,
  importSpotifyPlaylist,
  importSpotifySavedTracks,
  isSpotifyConnectionProblem,
  listSpotifyPlaylists,
  readSpotifyOutcome,
  spotifyConnectionQueryKey,
  spotifyPlaylistsQueryKey,
  type SpotifyConnection,
  type SpotifyImportResult,
  type SpotifyPlaylist,
} from "../../lib/spotify-api.js";
import { useRegisterCommands } from "../../state/commands.js";
import { useSpotifyImport } from "../../state/spotify-import.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * Import playlists from Spotify — ADR-0013.
 *
 * What this brings in is deliberately small: a track's title, artist, album
 * and length, as a streaming track. Spotify does not share tempo or key with
 * apps registered now, so the dialog says so before the DJ imports four
 * hundred tracks and wonders where the BPM column went.
 *
 * Connecting means leaving the page. Spotify's consent screen cannot be
 * framed, and its redirect has to land on the API's own address
 * (`127.0.0.1`), not this app's (`localhost`), so the round trip is:
 * here → Spotify → the API's callback → back here with `?spotify=<outcome>`.
 * `SpotifyImportHost` reads that outcome when the workspace reloads and
 * reopens the dialog where the DJ left off.
 */

export const DEMO_SPOTIFY_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to import from Spotify.";

/** Where a listener withdraws an app's access on Spotify's side. */
const SPOTIFY_APPS_URL = "https://www.spotify.com/account/apps/";

const OUTLINE_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";
const COMMIT_BUTTON =
  "border-border text-ink hover:border-accent hover:bg-accent-muted rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40";
const ROW_BUTTON =
  "border-border text-ink hover:border-accent hover:bg-accent-muted rounded-control shrink-0 border px-2 py-1 text-body transition-colors disabled:opacity-40";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/** The button in the library panel. Opens the dialog the shell hosts. */
export function SpotifyImportButton({ className }: { className: string }) {
  const source = useWorkspace((state) => state.source);
  const announce = useWorkspace((state) => state.announce);
  const open = useSpotifyImport((state) => state.open);

  const available = source === "live";

  return (
    // `title` sits on the wrapper because a disabled button emits no pointer
    // events; the same arrangement as the Serato button beside it.
    <span {...(available ? {} : { title: DEMO_SPOTIFY_HINT })} className="block">
      <Button
        aria-label={available ? "Import from Spotify" : `Import from Spotify. ${DEMO_SPOTIFY_HINT}`}
        onPress={() => (available ? open() : announce(DEMO_SPOTIFY_HINT))}
        className={className}
      >
        <ListMusic size={13} aria-hidden="true" />
        Import from Spotify
      </Button>
    </span>
  );
}

/**
 * The dialog's home, mounted once by the workspace shell.
 *
 * Not inside the library panel, although that is where the button is: the
 * layouts unmount the library (a closed drawer, a hidden column, a resize
 * across a breakpoint), and a dialog owned by it would vanish mid-import. It
 * also has to be here to meet the DJ on the way back from Spotify, when the
 * page has just loaded and the library may not be on screen.
 */
export function SpotifyImportHost() {
  const source = useWorkspace((state) => state.source);
  const announce = useWorkspace((state) => state.announce);
  const announceFailure = useWorkspace((state) => state.announceFailure);
  const queryClient = useQueryClient();
  const isOpen = useSpotifyImport((state) => state.isOpen);
  const open = useSpotifyImport((state) => state.open);
  const close = useSpotifyImport((state) => state.close);

  const available = source === "live";

  // The trip back from Spotify. Read once, then taken out of the address so a
  // reload or a bookmark does not announce a connection a second time.
  useEffect(() => {
    const { outcome, rest } = readSpotifyOutcome(window.location.search);
    if (rest === window.location.search) return;

    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${rest}${window.location.hash}`,
    );
    if (outcome === null) return;

    // Connected is half the job: the DJ came to import something. Any other
    // outcome reopens too, so the way to try again is in front of them.
    open();

    if (outcome !== "connected") {
      const message = SPOTIFY_OUTCOME_MESSAGE[outcome];
      if (message.failed) announceFailure(message.text);
      else announce(message.text);
      return;
    }

    // "Connected" is the one outcome that claims something, and the address
    // bar is not a witness: anyone can hand you a link that ends in
    // `?spotify=connected`. So the API is asked, and what it says is what is
    // announced. The dialog reads the same query and shares this request.
    void queryClient
      .fetchQuery({
        queryKey: spotifyConnectionQueryKey,
        queryFn: getSpotifyConnection,
        staleTime: 0,
      })
      .then(
        (status) => status.connected && !status.needsReconnect,
        () => false,
      )
      .then((connected) => {
        if (connected) announce(SPOTIFY_OUTCOME_MESSAGE.connected.text);
        else announceFailure(SPOTIFY_OUTCOME_MESSAGE.failed.text);
      });
  }, [announce, announceFailure, queryClient, open]);

  useRegisterCommands(
    "spotify-import",
    useMemo(
      () => [
        {
          id: "import-spotify",
          title: "Import from Spotify…",
          group: "library" as const,
          keywords: ["playlist", "streaming", "liked songs", "connect"],
          disabledReason: available ? null : "Sign in to import",
          run: open,
        },
      ],
      [available, open],
    ),
  );

  return isOpen && available ? <SpotifyImportDialog onClose={close} /> : null;
}

function SpotifyModal({
  busy,
  onClose,
  children,
}: {
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-lg">
        <Dialog className="border-border bg-surface-overlay rounded-panel flex max-h-[80vh] flex-col border p-4 shadow-2xl outline-none">
          <Heading slot="title" className="text-ink text-title font-medium">
            Import from Spotify
          </Heading>
          <p className="text-ink-muted mt-1 text-body">
            Adds a playlist's tracks to your library as streaming tracks: title, artist, album
            and length. Spotify does not share tempo or key, so those stay empty — tracks already
            in your library keep everything they have.
          </p>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function CloseRow({
  onClose,
  busy = false,
  children,
}: {
  onClose: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mt-4 flex shrink-0 items-center justify-end gap-2">
      <Button onPress={onClose} isDisabled={busy} className={OUTLINE_BUTTON}>
        Close
      </Button>
      {children}
    </div>
  );
}

export function SpotifyImportDialog({ onClose }: { onClose: () => void }) {
  const connection = useQuery({
    queryKey: spotifyConnectionQueryKey,
    queryFn: getSpotifyConnection,
    // Asked fresh each time the dialog opens: the answer changes on Spotify's
    // side (a revoked grant) without anything here hearing about it.
    staleTime: 0,
  });

  if (connection.isPending) {
    return (
      <SpotifyModal busy={false} onClose={onClose}>
        <p className="text-ink-muted mt-3 text-body">Checking the Spotify connection…</p>
        <CloseRow onClose={onClose} />
      </SpotifyModal>
    );
  }

  if (connection.isError) {
    return (
      <SpotifyModal busy={false} onClose={onClose}>
        <p role="alert" className="border-danger/50 text-danger mt-3 rounded border px-2 py-1.5 text-body">
          {errorMessage(connection.error, "Could not check the Spotify connection.")}
        </p>
        <CloseRow onClose={onClose}>
          <Button onPress={() => void connection.refetch()} className={COMMIT_BUTTON}>
            Try again
          </Button>
        </CloseRow>
      </SpotifyModal>
    );
  }

  const status = connection.data;

  if (!status.configured) {
    return (
      <SpotifyModal busy={false} onClose={onClose}>
        <div className="border-border-quiet text-ink-muted mt-3 rounded border px-2 py-1.5 text-body">
          <p className="text-ink">Spotify is not set up on this install yet.</p>
          <p className="mt-1">
            It needs the Client ID of a Spotify app of your own. Create one at{" "}
            <span className="text-ink font-mono">developer.spotify.com/dashboard</span>, then set{" "}
            <span className="text-ink font-mono">SPOTIFY_CLIENT_ID</span> in{" "}
            <span className="text-ink font-mono">.env</span> and restart the API. The redirect
            address to register is in <span className="text-ink font-mono">.env.example</span>.
          </p>
        </div>
        <CloseRow onClose={onClose} />
      </SpotifyModal>
    );
  }

  if (!status.connected || status.needsReconnect) {
    return <ConnectStep status={status} onClose={onClose} />;
  }

  return <PlaylistStep status={status} onClose={onClose} />;
}

/** Not connected, or connected to a grant that no longer works. */
function ConnectStep({ status, onClose }: { status: SpotifyConnection; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stale = status.connected && status.needsReconnect;

  const connect = async () => {
    setLeaving(true);
    setError(null);
    try {
      // The address comes from our own API, which builds it from a fixed
      // Spotify origin. Same tab: the callback sends the browser back here.
      window.location.assign(await beginSpotifyAuthorization());
    } catch (caught) {
      setError(errorMessage(caught, "Could not start connecting to Spotify."));
      setLeaving(false);
    }
  };

  const forget = async () => {
    setError(null);
    try {
      await disconnectSpotify();
      await queryClient.invalidateQueries({ queryKey: spotifyConnectionQueryKey });
    } catch (caught) {
      setError(errorMessage(caught, "Could not disconnect Spotify."));
    }
  };

  return (
    <SpotifyModal busy={leaving} onClose={onClose}>
      {stale ? (
        <p role="status" className="border-warn/40 text-warn mt-3 rounded border px-2 py-1.5 text-body">
          FlowGraph's access to {status.displayName ?? "your Spotify account"} has ended. Spotify
          retires it after six months, or when it is removed from your account. Connect again to
          keep importing.
        </p>
      ) : (
        <p className="text-ink-muted mt-3 text-body">
          Connecting opens Spotify so you can approve two things, then brings you back here:
          reading your playlists and Liked Songs, and starting and pausing playback in your
          Spotify app, which is how Play plays a Spotify track. FlowGraph cannot change your
          playlists or your library, and it never sees your password.
        </p>
      )}

      {error !== null && (
        <p role="alert" className="border-danger/50 text-danger mt-2 rounded border px-2 py-1.5 text-body">
          {error}
        </p>
      )}

      <CloseRow onClose={onClose} busy={leaving}>
        {stale && (
          <Button onPress={() => void forget()} isDisabled={leaving} className={OUTLINE_BUTTON}>
            Disconnect
          </Button>
        )}
        <Button onPress={() => void connect()} isDisabled={leaving} className={COMMIT_BUTTON}>
          {leaving ? "Opening Spotify…" : stale ? "Connect again" : "Connect Spotify"}
        </Button>
      </CloseRow>
    </SpotifyModal>
  );
}

/** What is being imported right now: a playlist's id, or the saved tracks. */
const SAVED = "saved-tracks";

type Outcome = { kind: "done"; text: string } | { kind: "failed"; text: string } | null;

function PlaylistStep({ status, onClose }: { status: SpotifyConnection; onClose: () => void }) {
  const queryClient = useQueryClient();
  const replaceTracks = useWorkspace((state) => state.replaceTracks);
  const announce = useWorkspace((state) => state.announce);
  const announceFailure = useWorkspace((state) => state.announceFailure);

  const [importing, setImporting] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const playlists = useInfiniteQuery({
    queryKey: spotifyPlaylistsQueryKey,
    queryFn: ({ pageParam }) => listSpotifyPlaylists(pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    // Spotify's answer, live. A retry would spend the account's rate limit on
    // a failure that is nearly always "reconnect" or "slow down".
    retry: false,
    staleTime: 0,
  });

  // The connection ended on Spotify's side since the status was read. Re-read
  // it, and this step gives way to the one that offers to connect again.
  const connectionEnded = isSpotifyConnectionProblem(playlists.error);
  useEffect(() => {
    if (connectionEnded) {
      void queryClient.invalidateQueries({ queryKey: spotifyConnectionQueryKey });
    }
  }, [connectionEnded, queryClient]);

  const run = async (id: string, name: string, start: () => Promise<SpotifyImportResult>) => {
    if (importing !== null) return;
    setImporting(id);
    setOutcome(null);
    announce(`Reading ${name} from Spotify…`);

    let text: string;
    try {
      text = describeSpotifyImport(await start(), name);
    } catch (caught) {
      const message = errorMessage(caught, "The Spotify import failed.");
      setOutcome({ kind: "failed", text: message });
      announceFailure(message);
      setImporting(null);
      if (isSpotifyConnectionProblem(caught)) {
        void queryClient.invalidateQueries({ queryKey: spotifyConnectionQueryKey });
      }
      return;
    }

    setOutcome({ kind: "done", text });
    announce(text);

    try {
      // Re-read rather than trusting the summary, as the Serato import does:
      // the summary counts rows and the library needs the rows.
      const library = await listAllTracks();
      replaceTracks(library.items.map(adaptTrack), { truncated: library.truncated });
    } catch {
      // The import happened; only the refresh did not. Saying "failed" about
      // the import would send the DJ to run it again for nothing.
      announceFailure("The tracks were imported, but the library could not be refreshed. Reload to see them.");
    } finally {
      setImporting(null);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    setOutcome(null);
    try {
      await disconnectSpotify();
      announce("Spotify is disconnected. Imported tracks stay in your library.");
      queryClient.removeQueries({ queryKey: spotifyPlaylistsQueryKey });
      await queryClient.invalidateQueries({ queryKey: spotifyConnectionQueryKey });
    } catch (caught) {
      setOutcome({ kind: "failed", text: errorMessage(caught, "Could not disconnect Spotify.") });
      setDisconnecting(false);
    }
  };

  // A connection made before Play could use Spotify was only asked to read.
  const [upgrading, setUpgrading] = useState(false);
  const allowPlayback = async () => {
    setUpgrading(true);
    setOutcome(null);
    try {
      // Authorizing again replaces the connection; nothing is disconnected
      // first, so a refusal on Spotify's screen leaves imports working.
      window.location.assign(await beginSpotifyAuthorization());
    } catch (caught) {
      setOutcome({
        kind: "failed",
        text: errorMessage(caught, "Could not start connecting to Spotify."),
      });
      setUpgrading(false);
    }
  };

  const busy = importing !== null || disconnecting || upgrading;
  const items = playlists.data?.pages.flatMap((page) => page.items) ?? [];
  const total = playlists.data?.pages[0]?.total ?? 0;

  return (
    <SpotifyModal busy={busy} onClose={onClose}>
      <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
        <p className="text-ink-muted min-w-0 truncate text-body">
          Connected as <span className="text-ink">{status.displayName ?? "your Spotify account"}</span>
        </p>
        <Button onPress={() => void disconnect()} isDisabled={busy} className={OUTLINE_BUTTON}>
          {disconnecting ? "Disconnecting…" : "Disconnect"}
        </Button>
      </div>
      {!grantsSpotifyPlayback(status) && (
        // A neutral notice: nothing is broken, and importing works as it is.
        <div className="border-border-quiet mt-2 flex shrink-0 items-center justify-between gap-2 rounded border px-2 py-1.5">
          <p className="text-ink-muted min-w-0 text-body">
            This connection can import but not play. To let Play use your Spotify app, approve
            playback control on Spotify.
          </p>
          <Button onPress={() => void allowPlayback()} isDisabled={busy} className={OUTLINE_BUTTON}>
            {upgrading ? "Opening Spotify…" : "Allow playback"}
          </Button>
        </div>
      )}
      <p className="text-ink-subtle mt-1 shrink-0 text-meta">
        Disconnecting deletes FlowGraph's access keys and keeps your imported tracks. To withdraw
        the permission on Spotify's side as well, remove FlowGraph under{" "}
        <a
          href={SPOTIFY_APPS_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent-text underline"
        >
          Apps in your Spotify account
        </a>
        .
      </p>

      {/* `shrink-0` on everything but the list: in a dialog at its height
          limit the list is what scrolls, not what crushes the result line. */}
      <div className="mt-2 min-h-[1.25rem] shrink-0">
        {outcome?.kind === "done" && (
          <p role="status" className="border-ok/40 text-ok rounded border px-2 py-1.5 text-body">
            {outcome.text}
          </p>
        )}
        {outcome?.kind === "failed" && (
          <p role="alert" className="border-danger/50 text-danger rounded border px-2 py-1.5 text-body">
            {outcome.text}
          </p>
        )}
      </div>

      <div className="mt-2 flex min-h-0 flex-col">
        <p className="text-ink-subtle text-section font-medium uppercase">
          {playlists.isPending
            ? "Your playlists"
            : `Liked Songs and ${total} playlist${total === 1 ? "" : "s"}`}
        </p>
        <ul
          aria-label="Spotify playlists"
          className="border-border-quiet mt-2 min-h-0 overflow-y-auto rounded border"
        >
          <PlaylistRow
            name="Liked Songs"
            detail="Tracks you have saved"
            url={null}
            isImporting={importing === SAVED}
            isDisabled={busy}
            onImport={() => void run(SAVED, "Liked Songs", importSpotifySavedTracks)}
          />
          {items.map((playlist) => (
            <PlaylistRow
              key={playlist.id}
              name={playlist.name}
              detail={playlistDetail(playlist)}
              url={playlist.url}
              isImporting={importing === playlist.id}
              isDisabled={busy}
              onImport={() =>
                void run(playlist.id, playlist.name, () => importSpotifyPlaylist(playlist.id))
              }
            />
          ))}
        </ul>

        {playlists.isPending && (
          <p className="text-ink-muted mt-2 text-body">Loading your playlists…</p>
        )}
        {/* Shown even when the connection is the problem. If it really has
            ended, the re-read above replaces this step; if Spotify only
            refused this one listing, nothing else would say so. */}
        {playlists.isError && (
          <p role="alert" className="border-danger/50 text-danger mt-2 rounded border px-2 py-1.5 text-body">
            {errorMessage(playlists.error, "Could not load your Spotify playlists.")}
          </p>
        )}
        {playlists.hasNextPage && (
          <Button
            onPress={() => void playlists.fetchNextPage()}
            isDisabled={playlists.isFetchingNextPage}
            className={`${OUTLINE_BUTTON} mt-2 self-start`}
          >
            {playlists.isFetchingNextPage
              ? "Loading…"
              : `Show more (${items.length} of ${total})`}
          </Button>
        )}
      </div>

      <CloseRow onClose={onClose} busy={busy}>
        {playlists.isError && (
          <Button onPress={() => void playlists.refetch()} isDisabled={busy} className={COMMIT_BUTTON}>
            Try again
          </Button>
        )}
      </CloseRow>
    </SpotifyModal>
  );
}

/** Owner and size, leaving out whichever Spotify did not say. Never a made-up zero. */
function playlistDetail(playlist: SpotifyPlaylist): string {
  const parts: string[] = [];
  if (playlist.ownerName !== null) parts.push(playlist.ownerName);
  if (playlist.trackCount !== null) {
    parts.push(`${playlist.trackCount} track${playlist.trackCount === 1 ? "" : "s"}`);
  }
  if (playlist.collaborative) parts.push("collaborative");
  return parts.join(" · ");
}

function PlaylistRow({
  name,
  detail,
  url,
  isImporting,
  isDisabled,
  onImport,
}: {
  name: string;
  detail: string;
  url: string | null;
  isImporting: boolean;
  isDisabled: boolean;
  onImport: () => void;
}) {
  return (
    <li className="border-border-quiet flex items-center gap-2 border-b px-2 py-1.5 text-body last:border-b-0">
      <span className="min-w-0 flex-1">
        <span className="text-ink block truncate">{name}</span>
        {detail !== "" && <span className="text-ink-subtle block truncate text-meta">{detail}</span>}
      </span>
      {url !== null && (
        // Spotify's terms ask that its content links back to it.
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`Open ${name} in Spotify`}
          className="text-ink-muted hover:text-ink flex shrink-0 items-center gap-1 text-meta"
        >
          Spotify
          <ExternalLink size={11} aria-hidden="true" />
        </a>
      )}
      <Button
        onPress={onImport}
        isDisabled={isDisabled}
        aria-label={isImporting ? `Importing ${name}` : `Import ${name}`}
        className={ROW_BUTTON}
      >
        {isImporting ? "Importing…" : "Import"}
      </Button>
    </li>
  );
}
