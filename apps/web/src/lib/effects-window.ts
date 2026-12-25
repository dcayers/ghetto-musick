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
  "Effects on Spotify songs are on. Keep this window open. It can be behind FlowGraph. Closing " +
  "it turns them off.";

/** Whether this browser can share a tab and leave it silent. Chrome and Edge can. */
export function canHearTab(): boolean {
  const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (typeof devices?.getDisplayMedia !== "function") return false;
  const known = devices.getSupportedConstraints() as Record<string, boolean | undefined>;
  return known.suppressLocalAudioPlayback === true;
}

/** To be called while a press is being handled. Null when the browser does not let it open. */
export function openEffectsWindow({ onSound, onClosed }: EffectsWindowDeps): EffectsWindow | null {
  const opened = window.open("", "flowgraph-effects", "popup,width=440,height=300");
  if (opened === null) return null;
  // It is of this page's origin, and has all that a window has.
  const helper = opened as Window & typeof globalThis;
  (navigator.mediaDevices as SharingDevices).setCaptureHandleConfig?.({
    handle: HANDLE,
    permittedOrigins: [location.origin],
  });

  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let isClosed = false;
  const letGo = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    context?.close().catch(() => undefined);
    context = null;
  };
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    clearInterval(looking);
    window.removeEventListener("pagehide", close);
    letGo();
    helper.close();
    onClosed();
  };
  const looking = setInterval(() => helper.closed && close(), LOOK_MS);
  helper.addEventListener("pagehide", close);
  // Nobody would move the effects any more, and the tab would stay silent.
  window.addEventListener("pagehide", close);

  const { say, button } = write(helper);
  const share = async () => {
    button.disabled = true;
    const trouble = await listen();
    button.disabled = false;
    if (isClosed) return;
    say(trouble ?? IS_ON);
    if (trouble !== null) {
      letGo();
      return;
    }
    button.textContent = "Turn effects off";
    button.onclick = close;
    onSound({ context: context!, source: context!.createMediaStreamSource(stream!) });
  };
  /** Null when the tab is heard. Otherwise why not, for the DJ. */
  const listen = async (): Promise<string | null> => {
    try {
      stream = await helper.navigator.mediaDevices.getDisplayMedia(SHARE);
    } catch (error) {
      return (error as { name?: unknown }).name === "NotAllowedError" ? REFUSED : FAILED;
    }
    const pictures: SharedTrack[] = stream.getVideoTracks();
    // Asked before the picture is dropped, which is what knows.
    const isOther = pictures.some(
      (picture) =>
        typeof picture.getCaptureHandle === "function" &&
        picture.getCaptureHandle()?.handle !== HANDLE,
    );
    for (const picture of pictures) picture.stop();
    if (isOther) return OTHER_TAB;
    const [sound] = stream.getAudioTracks();
    if (sound === undefined) return NO_SOUND;
    // "Stop sharing", in the bar that the browser puts over the tab.
    sound.addEventListener("ended", close);
    try {
      context = new helper.AudioContext({ latencyHint: "interactive" });
      await context.resume();
    } catch {
      return FAILED;
    }
    return null;
  };
  button.onclick = () => void share();
  helper.focus();
  return { close, focus: () => helper.focus() };
}

/** What is in the window, in the app's own looks. */
function write(helper: Window): { say: (what: string) => void; button: HTMLButtonElement } {
  const { document: page } = helper;
  page.title = "FlowGraph effects";
  page.documentElement.lang = "en";
  page.documentElement.className = document.documentElement.className;
  for (const [name, value] of Object.entries(document.documentElement.dataset)) {
    page.documentElement.dataset[name] = value;
  }
  // Left from before the app was loaded again, when the window was still open then.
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
  return { say: (what) => (words.textContent = what), button };
}
