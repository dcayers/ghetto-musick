/**
 * The small window that effects on Spotify songs are heard from — ADR-0014,
 * amendment on effects.
 *
 * Spotify's player gives the page no sound. A browser does let the DJ share a tab
 * with its sound, and then that sound can be played through the effects. It cannot be
 * done in the tab itself: what comes out of the effects would be part of what is
 * shared, and go in again. So the tab is shared with a window beside it, and is
 * silent for as long as it is.
 *
 * The sound goes from the tab to the speakers by way of the effects and nowhere else.
 * It is not recorded, kept or sent, and the picture that comes with it is dropped.
 *
 * The window outlives the page that opened it. When FlowGraph is loaded again the tab
 * stays shared, and the window hands itself to the new page, so that the DJ is not
 * asked each time. When no new page comes, it closes and the tab is heard by itself.
 */

export interface TabSound {
  /** The window's own. What plays in one of the tab's would be shared again. */
  readonly context: AudioContext;
  /** Everything that sounds in the FlowGraph tab, the songs from files included. */
  readonly source: AudioNode;
}

export interface EffectsWindow {
  /** The tab is heard as it was before. */
  close(): void;
  focus(): void;
}

export interface EffectsWindowDeps {
  /** The DJ has shared the tab, and this is what sounds in it from now on. */
  readonly onSound: (sound: TabSound) => void;
  /** The window is closed, or the tab is not shared any more. Said once. */
  readonly onClosed: () => void;
}

/* As much as is used of what TypeScript has no types for yet. */
interface SharingDevices extends MediaDevices {
  setCaptureHandleConfig?(config: {
    readonly handle: string;
    readonly permittedOrigins: readonly string[];
  }): void;
}
interface SharedTrack extends MediaStreamTrack {
  getCaptureHandle?(): { readonly handle?: string } | null;
}

/** Kept in the window, which is there for longer than the page. */
interface Shared extends TabSound {
  readonly stream: MediaStream;
}
/** What the window does by itself, when there is no page to do it. */
interface OwnScript {
  /** Closes the window when the tab is not shared any more. */
  watch(sound: MediaStreamTrack): void;
  /** The page is gone. Gives the window to the next one, or closes it when none has come by then. */
  left(waitMs: number): void;
  /** There is a page. */
  back(): void;
}
/** It is of this page's origin, and has all that a window has. */
type HelperWindow = Window &
  typeof globalThis & { flowgraphShared?: Shared; flowgraphOwn?: OwnScript };
type AppWindow = Window & { flowgraphTakesEffects?: (helper: HelperWindow) => void };

/**
 * Has to be a script of the window itself. The browser runs nothing that a page has
 * left in another window, once that page is gone.
 */
const OWN_SCRIPT = `(() => {
  let looking;
  window.flowgraphOwn = {
    watch: (sound) => sound.addEventListener("ended", () => window.close()),
    left: (waitMs) => {
      const until = Date.now() + waitMs;
      clearInterval(looking);
      looking = setInterval(() => {
        let take;
        // Refused when the tab has gone on to another site.
        try { take = window.opener && window.opener.flowgraphTakesEffects; } catch {}
        if (take) take(window);
        else if (Date.now() > until) window.close();
      }, 200);
    },
    back: () => clearInterval(looking),
  };
})();`;
/** How long it waits for FlowGraph to be loaded again. The tab is heard meanwhile, without effects. */
const WAIT_MS = 30_000;

/** The app's tab by its name, by which one that is shared can be told from another. */
const HANDLE = `flowgraph-${Math.random().toString(36).slice(2)}`;
/** How often it is looked at whether the window is still there. */
const LOOK_MS = 1_000;

const SHARE = {
  video: { displaySurface: "browser" },
  audio: {
    // The tab is not to be heard beside what comes out of the effects.
    suppressLocalAudioPlayback: true,
    // These are for a voice, and spoil music.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
  selfBrowserSurface: "exclude",
  surfaceSwitching: "exclude",
  systemAudio: "exclude",
  monitorTypeSurfaces: "exclude",
} as DisplayMediaStreamOptions;

const HOW =
  "Press the button. The browser then asks what to share. Choose the tab with FlowGraph in it, " +
  "and leave its audio switched on.";
const REFUSED = "Nothing was shared. Press the button to choose the FlowGraph tab.";
const OTHER_TAB = "That was another tab. Press the button again and choose the one with FlowGraph in it.";
const NO_SOUND =
  "The tab was shared without its sound. Press the button again, choose the FlowGraph tab, and " +
  "leave its audio switched on.";
const FAILED = "The browser could not share the tab. Press the button to try again.";
const IS_ON =
  "Effects on Spotify songs are on. Keep this window open. It can be behind FlowGraph, and they " +
  "stay on when you reload FlowGraph. Closing it turns them off.";
const IS_WAITING = "FlowGraph is loading. Effects on Spotify songs go on when it is back.";

/** Whether this browser can share a tab and leave it silent. Chrome and Edge can. */
export function canHearTab(): boolean {
  const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (typeof devices?.getDisplayMedia !== "function") return false;
  const known = devices.getSupportedConstraints() as Record<string, boolean | undefined>;
  return known.suppressLocalAudioPlayback === true;
}

/**
 * To be called while a press is being handled. Null when the browser does not let it
 * open. The tab can be shared in it already, from before the page was loaded again:
 * its sound is then there at once.
 */
export function openEffectsWindow(deps: EffectsWindowDeps): EffectsWindow | null {
  const opened = window.open("", "flowgraph-effects", "popup,width=440,height=300");
  if (opened === null) return null;
  const effects = work(opened as HelperWindow, deps);
  effects.focus();
  return effects;
}

/**
 * Tells of a window with the tab shared in it, from before the page was loaded again.
 * What it is told with works the window from then on.
 */
export function onEffectsWindowBack(
  onBack: (take: (deps: EffectsWindowDeps) => EffectsWindow) => void,
): void {
  (window as AppWindow).flowgraphTakesEffects = (helper) => onBack((deps) => work(helper, deps));
}

function work(helper: HelperWindow, { onSound, onClosed }: EffectsWindowDeps): EffectsWindow {
  (navigator.mediaDevices as SharingDevices).setCaptureHandleConfig?.({
    handle: HANDLE,
    permittedOrigins: [location.origin],
  });
  const { say, button } = write(helper);
  const own = helper.flowgraphOwn!;
  own.back();

  let isClosed = false;
  const letGo = () => {
    helper.flowgraphShared?.stream.getTracks().forEach((track) => track.stop());
    helper.flowgraphShared?.context.close().catch(() => undefined);
    delete helper.flowgraphShared;
  };
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    clearInterval(looking);
    window.removeEventListener("pagehide", leave);
    letGo();
    helper.close();
    onClosed();
  };
  /** The page goes, and may be back in a moment. */
  const leave = () => {
    const shared = helper.flowgraphShared;
    if (shared === undefined) {
      close();
      return;
    }
    // Nobody moves the effects now. What sounds goes past them.
    shared.source.disconnect();
    shared.source.connect(shared.context.destination);
    say(IS_WAITING);
    // What it does is this page's, and gone with it.
    button.hidden = true;
    delete (window as AppWindow).flowgraphTakesEffects;
    own.left(WAIT_MS);
  };
  const looking = setInterval(() => helper.closed && close(), LOOK_MS);
  helper.addEventListener("pagehide", close);
  window.addEventListener("pagehide", leave);

  const start = ({ context, source }: Shared) => {
    say(IS_ON);
    button.textContent = "Turn effects off";
    button.onclick = close;
    source.disconnect();
    onSound({ context, source });
  };
  const share = async () => {
    button.disabled = true;
    const got = await listen(helper);
    button.disabled = false;
    if (typeof got === "string") {
      if (!isClosed) say(got);
      return;
    }
    helper.flowgraphShared = got;
    if (isClosed) {
      letGo();
      return;
    }
    // "Stop sharing", in the bar that the browser puts over the tab, or the tab is closed.
    own.watch(got.stream.getAudioTracks()[0]!);
    start(got);
  };
  button.onclick = () => void share();
  const shared = helper.flowgraphShared;
  if (shared?.stream.active === true) start(shared);
  return { close, focus: () => helper.focus() };
}

/** Asks the DJ for the tab. The answer is its sound, or why there is none, for them to read. */
async function listen(helper: HelperWindow): Promise<Shared | string> {
  let stream: MediaStream;
  try {
    stream = await helper.navigator.mediaDevices.getDisplayMedia(SHARE);
  } catch (error) {
    return (error as { name?: unknown }).name === "NotAllowedError" ? REFUSED : FAILED;
  }
  const refuse = (why: string) => {
    stream.getTracks().forEach((track) => track.stop());
    return why;
  };
  const pictures: SharedTrack[] = stream.getVideoTracks();
  // Asked before the picture is dropped, which is what knows.
  const isOther = pictures.some(
    (picture) =>
      typeof picture.getCaptureHandle === "function" &&
      picture.getCaptureHandle()?.handle !== HANDLE,
  );
  if (isOther) return refuse(OTHER_TAB);
  for (const picture of pictures) picture.stop();
  if (stream.getAudioTracks().length === 0) return refuse(NO_SOUND);
  const context = new helper.AudioContext({ latencyHint: "interactive" });
  try {
    await context.resume();
  } catch {
    return refuse(FAILED);
  }
  return { stream, context, source: context.createMediaStreamSource(stream) };
}

/** What is in the window, in the app's own looks. */
function write(helper: HelperWindow): { say: (what: string) => void; button: HTMLButtonElement } {
  const { document: page } = helper;
  page.title = "FlowGraph effects";
  page.documentElement.lang = "en";
  page.documentElement.className = document.documentElement.className;
  for (const [name, value] of Object.entries(document.documentElement.dataset)) {
    page.documentElement.dataset[name] = value;
  }
  // Those from before the app was loaded again.
  page.head.querySelectorAll("style, link").forEach((old) => old.remove());
  document.head
    .querySelectorAll('style, link[rel="stylesheet"]')
    .forEach((looks) => page.head.append(page.importNode(looks, true)));

  const main = page.createElement("main");
  main.className = "bg-surface text-ink flex min-h-dvh flex-col items-start gap-3 p-5";
  const heading = page.createElement("h1");
  heading.className = "text-title font-semibold";
  heading.textContent = "Hear effects on Spotify songs";
  const words = page.createElement("p");
  words.className = "text-body text-ink-muted";
  words.setAttribute("role", "status");
  words.textContent = HOW;
  const button = page.createElement("button");
  button.type = "button";
  button.className =
    "bg-accent-strong hover:bg-accent rounded-control px-3 py-1.5 text-body font-medium text-white disabled:opacity-40";
  button.textContent = "Share the FlowGraph tab";
  main.append(heading, words, button);
  page.body.replaceChildren(main);
  if (helper.flowgraphOwn === undefined) {
    const own = page.createElement("script");
    own.textContent = OWN_SCRIPT;
    page.head.append(own);
  }
  return { say: (what) => (words.textContent = what), button };
}
