import {
  StrictMode,
  Suspense,
  lazy,
  useEffect,
  useReducer,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import "@xyflow/react/dist/style.css";
import "./styles/theme.css";

import {
  listTracks,
  listAllTracks,
  isUnauthenticated,
  ApiError,
} from "./lib/api.js";
import { createGraph, getGraph, listGraphs } from "./lib/graph-api.js";
import { createSet } from "./lib/set-api.js";
import { loadInitialSet } from "./lib/active-set.js";
import { adaptGraph, adaptSet, adaptTrack } from "./lib/adapt.js";
import { SignIn } from "./components/sign-in.js";
import { WorkspaceLayout } from "./components/workspace-layout.js";
import { TopNav } from "./components/top-nav.js";
import { TransportBar } from "./components/transport-bar.js";
import { LibraryPanel } from "./components/library/library-panel.js";
import { GraphCanvas } from "./components/graph/graph-canvas.js";
import { SetTimeline } from "./components/set-timeline.js";
import { SetList } from "./components/set-list.js";
import { TimelineView } from "./components/timeline-view.js";
import { InspectorPanel } from "./components/inspector/inspector-panel.js";
import { EmptyState } from "./components/primitives.js";
import { timedRead, useWorkspace } from "./state/workspace.js";
import {
  createApiWait,
  isWaiting,
  nextTryText,
  spokenFor,
  type ApiWaitState,
} from "./api-wait.js";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A 401 means "sign in", not "try again" — retrying just delays the
      // sign-in form and burns requests.
      retry: (failureCount, error) => !isUnauthenticated(error) && failureCount < 2,
      staleTime: 30_000,
    },
  },
});

/** One for the page, so that its reads wait together and ask one at a time. */
const apiWait = createApiWait(() => document.visibilityState === "hidden");
const useApiWait = () => useSyncExternalStore(apiWait.subscribe, apiWait.getState);

/**
 * A read that the page can show nothing without: the first one waits for an
 * API that is away. A later one has what was read before to fall back on, so
 * it fails like any other. So does every one made under an open workspace,
 * which is as good as it was. `LiveWorkspace` says that it could not be
 * refreshed.
 */
const firstReadWaits =
  <T,>(ask: () => Promise<T>) =>
  ({ client, queryKey }: QueryFunctionContext) =>
    client.getQueryData(queryKey) === undefined && useWorkspace.getState().source !== "live"
      ? apiWait.until(ask)
      : ask();

/**
 * Session gate.
 *
 * There is no `/v1/me` endpoint yet, so authentication is probed by making a
 * real request and treating 401 as "signed out". Crude but honest: it tests
 * the thing that actually matters, which is whether the API will serve this
 * session.
 */
function App() {
  const [sessionKey, setSessionKey] = useState(0);
  // Held here rather than only in `Workspace`, because the screen that most
  // needs it is the one shown when the API cannot be reached at all — and that
  // screen renders before `Workspace` ever mounts.
  const [useDemo, setUseDemo] = useState(false);

  const waiting = useApiWait();
  useEffect(() => {
    document.addEventListener("visibilitychange", apiWait.visibilityChanged);
    return () => document.removeEventListener("visibilitychange", apiWait.visibilityChanged);
  }, []);

  const { error, isPending } = useQuery({
    queryKey: ["session-probe", sessionKey],
    queryFn: firstReadWaits(() => listTracks({ limit: 1 })),
    retry: false,
  });

  /**
   * Whoever signs in next may not be who was here, so nothing read for one is
   * left for the other: not in the query cache, and not in the store, which
   * otherwise goes on holding the workspace it has open.
   */
  const startOver = () => {
    queryClient.clear();
    useWorkspace.getState().closeWorkspace();
    setSessionKey((key) => key + 1);
  };

  // The demo needs no API, and there is no way back from it but a reload.
  const openDemo = () => {
    apiWait.stop();
    setUseDemo(true);
  };

  if (useDemo) return <WorkspaceShell />;

  // Before `isPending`: a read that waits for the API is one that is pending.
  if (isWaiting(waiting)) return <ApiAway waiting={waiting} onOpenDemo={openDemo} />;

  if (isPending) {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState title="Loading workspace…" />
      </div>
    );
  }

  if (isUnauthenticated(error)) return <SignIn onSignedIn={startOver} />;

  return <Workspace onSessionExpired={startOver} />;
}

/**
 * The API is not answering, and never has since the page needed it.
 *
 * It says that it is connecting for as long as a restart may take, and only
 * then that the server cannot be reached. Naming the server rather than the
 * data: "could not load your graphs" sends the DJ looking for a problem with
 * their graphs, which is the one place the problem is not.
 */
function ApiAway({ waiting, onOpenDemo }: { waiting: ApiWaitState; onOpenDemo: () => void }) {
  if (waiting.stage === "connecting") {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState title="Connecting to the FlowGraph API…" />
      </div>
    );
  }

  return (
    <div className="grid h-screen place-items-center">
      <EmptyState
        title="Can't reach the FlowGraph API."
        hint={
          waiting.error instanceof ApiError
            ? `The server answered ${waiting.error.status}. Check that it is running, then try again.`
            : "No response from the server. Check that it is running, then try again."
        }
        actions={
          <>
            <NextTry at={waiting.nextAt} />
            <button type="button" className={ACTION_CLASS} onClick={apiWait.tryNow}>
              Try again
            </button>
            {/* The demo needs no API, so it stays reachable exactly when
                everything else is not. */}
            <button type="button" className={QUIET_ACTION_CLASS} onClick={onOpenDemo}>
              Open the demo
            </button>
          </>
        }
      />
    </div>
  );
}

/** Counts down to the next try. Not a live region: it would never be quiet. */
function NextTry({ at }: { at: number | null }) {
  const [, tick] = useReducer((ticks: number) => ticks + 1, 0);
  useEffect(() => {
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [at]);

  return (
    <p className="text-ink-subtle basis-full text-body tabular-nums">
      {nextTryText(at, Date.now())}
    </p>
  );
}

/**
 * Tells a screen reader that the app is waiting for the API, and that it is
 * back. Mounted beside the screens rather than in them, because a live region
 * that arrives with its words already in it is not read out.
 */
function ApiWaitStatus() {
  const { stage } = useApiWait();
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {spokenFor(stage)}
    </span>
  );
}

const ACTION_CLASS =
  "bg-accent-strong hover:bg-accent rounded-md px-3 py-1.5 text-body font-medium text-white disabled:opacity-60";
const QUIET_ACTION_CLASS =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-md border px-3 py-1.5 text-body font-medium";

/**
 * Chooses the workspace's data source.
 *
 * A workspace with a graph opens on it, live. A brand-new one has nothing to
 * open, so it is offered the two honest starting points: create a graph, or
 * look at the demo snapshot. The snapshot is never shown as though it were the
 * user's own data — taking it is a decision made here, on a screen that says
 * what it is.
 */
function Workspace({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [useDemo, setUseDemo] = useState(false);
  const queryClient = useQueryClient();

  const graphs = useQuery({ queryKey: ["graphs"], queryFn: firstReadWaits(listGraphs) });

  /**
   * Creating a workspace creates both halves of it.
   *
   * A graph with no set leaves the timeline permanently empty with no way to
   * fill it, which is the dead end this whole screen exists to avoid. The set
   * is created first so a failure leaves nothing rather than an orphan graph.
   */
  const create = useMutation({
    mutationFn: async () => {
      await createSet({ name: "Untitled set" });
      return createGraph("Untitled graph");
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["graphs"] });
      await queryClient.invalidateQueries({ queryKey: ["set", "active"] });
    },
  });

  if (useDemo) return <WorkspaceShell />;

  if (graphs.isPending) {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState title="Loading workspace…" />
      </div>
    );
  }

  // A failed read of a list that is already here leaves the list, and the
  // workspace opened from it, standing. A session that has run out does not.
  if (graphs.data === undefined || isUnauthenticated(graphs.error)) {
    /*
     * A session can expire between the gate and this read, and "Try again" can
     * never recover from it — every retry is another 401. Offering the sign-in
     * form is the only exit.
     */
    if (isUnauthenticated(graphs.error)) {
      return (
        <div className="grid h-screen place-items-center">
          <EmptyState
            title="Your session expired."
            hint="Sign in again to get back to your workspace. Nothing was lost."
            actions={
              <button type="button" className={ACTION_CLASS} onClick={onSessionExpired}>
                Sign in again
              </button>
            }
          />
        </div>
      );
    }

    // The API answered, and this is what it said. One that cannot be reached
    // is waited for, on the screen that `App` shows.
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState
          title="Could not load your graphs."
          hint={graphs.error instanceof Error ? graphs.error.message : undefined}
          actions={
            <>
              <button type="button" className={ACTION_CLASS} onClick={() => void graphs.refetch()}>
                Try again
              </button>
              <button type="button" className={QUIET_ACTION_CLASS} onClick={() => setUseDemo(true)}>
                Open the demo
              </button>
            </>
          }
        />
      </div>
    );
  }

  const first = graphs.data[0];
  if (first === undefined) {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState
          title="This workspace has no graphs yet."
          hint="Create one to start planning, or open the demo to see a populated workspace. The demo is a fixed snapshot — nothing in it is saved."
          actions={
            <>
              <button
                type="button"
                className={ACTION_CLASS}
                disabled={create.isPending}
                onClick={() => create.mutate()}
              >
                {create.isPending ? "Creating…" : "Create a graph"}
              </button>
              <button
                type="button"
                className={QUIET_ACTION_CLASS}
                onClick={() => setUseDemo(true)}
              >
                Open the demo
              </button>
            </>
          }
        />
      </div>
    );
  }

  return <LiveWorkspace graphId={first.id} />;
}

/**
 * Loads one graph, one set and the track library, and opens them in the store.
 *
 * The shell is not rendered until the store actually holds live data. It would
 * otherwise mount against the demo snapshot for a frame and then swap, which
 * reads as the user's workspace briefly containing someone else's tracks.
 *
 * What these queries hold is the workspace as it was read. Once it is open the
 * store has the only copy that knows of any edit, so it is opened once, and
 * what is read afterwards is offered to the store rather than put in it. A
 * read that fails afterwards changes nothing at all.
 */
function LiveWorkspace({ graphId }: { graphId: string }) {
  const hydrateLive = useWorkspace((state) => state.hydrateLive);
  const refreshGraph = useWorkspace((state) => state.refreshGraph);
  const replaceTracks = useWorkspace((state) => state.replaceTracks);
  const isOpen = useWorkspace((state) => state.source === "live");

  // Both are read again when the DJ comes back to this browser tab, for what
  // another one has changed. How that is fitted in with what has been edited
  // here is the store's to decide: see "reading again" in `state/workspace.ts`.
  const graph = useQuery({
    queryKey: ["graph", graphId],
    queryFn: firstReadWaits(() => timedRead(() => getGraph(graphId))),
  });
  const tracks = useQuery({
    queryKey: ["tracks", "all"],
    queryFn: firstReadWaits(() => timedRead(listAllTracks)),
  });

  /**
   * The set to open, resolved in one query.
   *
   * A workspace may legitimately have no set, and that is a value rather than
   * an error — `null` flows through to an empty timeline that says so. The
   * set opened is the one the DJ last had open, or the newest; after that the
   * store owns which set is open (`switchSet`) and what is in it, so this
   * never refetches on its own and its answer is used once.
   */
  const setQuery = useQuery({
    queryKey: ["set", "active"],
    queryFn: firstReadWaits(loadInitialSet),
    staleTime: Infinity,
  });

  const graphRead = graph.data;
  const trackRead = tracks.data;
  const setData = setQuery.data;
  const setLoaded = setQuery.isSuccess;

  useEffect(() => {
    if (isOpen || !graphRead || !trackRead || !setLoaded) return;
    hydrateLive({
      graph: adaptGraph(graphRead.data),
      tracks: trackRead.data.items.map(adaptTrack),
      set: setData ? adaptSet(setData) : null,
      // Said by the library panel for as long as it holds, not announced
      // once: a toast fades, and every sort and filter after it would still
      // be over a partial list.
      libraryTruncated: trackRead.data.truncated,
    });
  }, [isOpen, graphRead, trackRead, setData, setLoaded, hydrateLive]);

  useEffect(() => {
    if (isOpen && graphRead) refreshGraph(adaptGraph(graphRead.data), graphRead.startedAt);
  }, [isOpen, graphRead, refreshGraph]);

  useEffect(() => {
    if (!isOpen || !trackRead) return;
    replaceTracks(trackRead.data.items.map(adaptTrack), {
      truncated: trackRead.data.truncated,
      startedAt: trackRead.startedAt,
    });
  }, [isOpen, trackRead, replaceTracks]);

  /*
   * Said once for each time the API stops answering, not for each read: this
   * stays true until a read succeeds. It fades, because there is nothing to do
   * about it. The next return to the tab tries again, and an edit that cannot
   * be saved speaks for itself.
   */
  const announce = useWorkspace((state) => state.announce);
  const couldNotRefresh =
    isOpen &&
    [graph, tracks].some((read) => read.isRefetchError && !isUnauthenticated(read.error));
  useEffect(() => {
    if (!couldNotRefresh) return;
    announce(
      "Could not check for changes made in other windows. Everything here is as you left it.",
    );
  }, [couldNotRefresh, announce]);

  // Only while there is nothing to show. A read that failed on coming back to
  // the tab leaves the open workspace as good as it was.
  const error = isOpen ? null : (graph.error ?? tracks.error ?? setQuery.error);
  if (error) {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState
          title="Could not load the graph."
          hint={error instanceof Error ? error.message : undefined}
          actions={
            <button
              type="button"
              className={ACTION_CLASS}
              onClick={() => {
                void graph.refetch();
                void tracks.refetch();
                void setQuery.refetch();
              }}
            >
              Try again
            </button>
          }
        />
      </div>
    );
  }

  if (!isOpen) {
    return (
      <div className="grid h-screen place-items-center">
        <EmptyState title="Loading workspace…" />
      </div>
    );
  }

  return <WorkspaceShell />;
}

/** The four surfaces, over whichever source the store currently holds. */
function WorkspaceShell() {
  const view = useWorkspace((state) => state.view);

  return (
    <WorkspaceLayout
      // The transport strip belongs with the bar: it is workspace chrome, shown
      // over every view, and takes no height while nothing is playing.
      nav={
        <>
          <TopNav />
          <TransportBar />
        </>
      }
      library={<LibraryPanel />}
      graph={
        view === "graph" ? (
          <GraphCanvas />
        ) : view === "timeline" ? (
          <TimelineView />
        ) : (
          <SetList />
        )
      }
      // The Timeline view is the set; showing the bottom panel as well would
      // draw it twice. The layout drops the row (or the tab) for a null slot.
      timeline={view === "timeline" ? null : <SetTimeline />}
      inspector={<InspectorPanel />}
    />
  );
}

/**
 * The root is cached on its container.
 *
 * Vite re-executes this module on every hot update, and a bare `createRoot`
 * would mint a second root over the same node each time — React logs an error
 * and the old tree keeps running. Reusing the root makes HMR behave like a
 * re-render, which is the point of it.
 */
const container = document.getElementById("root")!;
type RootContainer = HTMLElement & { __flowgraphRoot?: ReturnType<typeof createRoot> };
const host = container as RootContainer;
host.__flowgraphRoot ??= createRoot(container);

/**
 * Tutorial mode is its own page at /tutorial, not a view of the workspace.
 *
 * It needs no session and no API (it runs from a deck and this browser's
 * storage), so it sits outside the session gate and still opens when the API
 * cannot be reached. The two are joined by plain links: leaving the workspace
 * for a lesson is a page load, which keeps the workspace's undo history and
 * global shortcuts from running underneath a lesson. Loaded on demand, so the
 * workspace does not pay for the lessons.
 */
const TutorialPage = lazy(() => import("./components/tutorial/tutorial-page.js"));
const isTutorial = /^\/tutorial(\/|$)/.test(window.location.pathname);

host.__flowgraphRoot.render(
  <StrictMode>
    {isTutorial ? (
      <Suspense fallback={null}>
        <TutorialPage />
      </Suspense>
    ) : (
      <QueryClientProvider client={queryClient}>
        <ApiWaitStatus />
        <App />
      </QueryClientProvider>
    )}
  </StrictMode>,
);
