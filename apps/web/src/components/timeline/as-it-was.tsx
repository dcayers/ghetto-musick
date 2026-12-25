import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** How long after the last turn of the wheel a zoom is taken to be over. */
const ZOOM_RESTS_MS = 150;

const Zooming = createContext({ isZooming: false, goOnZooming: (): void => undefined });

/**
 * Whether the wheel, a pinch or the overview is zooming the lanes, or was a
 * moment ago, and what each of those calls at every step of it.
 */
export const useZooming = () => useContext(Zooming);

/** Knows it for everything in it, and has that drawn in full once the zoom is over. */
export function ZoomingLanes({ children }: { children: ReactNode }) {
  const [isZooming, setIsZooming] = useState(false);
  const rests = useRef(0);
  const goOnZooming = useCallback(() => {
    setIsZooming(true);
    window.clearTimeout(rests.current);
    rests.current = window.setTimeout(() => setIsZooming(false), ZOOM_RESTS_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(rests.current), []);
  const zooming = useMemo(() => ({ isZooming, goOnZooming }), [isZooming, goOnZooming]);
  return <Zooming value={zooming}>{children}</Zooming>;
}

/**
 * What is in it, or while `isKept` what was in it when that began.
 *
 * React goes no further into something that is the very same element as last
 * time, so whatever is kept costs nothing to draw again. It is for what nobody
 * can see: a pinch draws the lanes at another scale at every frame, and forty
 * songs with all that is on them take several frames to work out.
 */
export function AsItWas({ isKept, children }: { isKept: boolean; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  if (!isKept || last.current === null) last.current = children;
  return last.current;
}

/**
 * The same for what can be seen and does not go by the scale: the words, the
 * buttons and the menus of a clip, a mix or the toolbar. They are most of the
 * work of a step of a zoom, which moves some of them and changes none.
 *
 * `look` is all that they are drawn from, the same number of things each time.
 * When one of those is another they are drawn again, in the middle of a zoom
 * too: a clip that has become too narrow for a button loses it at that step.
 * What is left out of it is late, by no more than the rest of the zoom, and so
 * are the functions they were given. Anything in here that does go by the scale
 * has to hear of it for itself, from a context.
 */
export function KeptInZoom({
  look,
  children,
}: {
  look: readonly unknown[];
  children: ReactNode;
}) {
  const { isZooming } = useZooming();
  const last = useRef<{ readonly look: readonly unknown[]; readonly children: ReactNode }>(null);
  if (
    !isZooming ||
    last.current === null ||
    look.some((each, at) => !Object.is(each, last.current!.look[at]))
  ) {
    last.current = { look, children };
  }
  return last.current.children;
}
