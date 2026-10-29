import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type DependencyList, type RefObject } from 'react';
import { audioEngine, type EngineSnapshot } from '../audio/engine';

/** Current hash route split into segments, e.g. "#/voice/abc/speak" → ["voice", "abc", "speak"]. */
export function useHashRoute(): [string[], (path: string) => void] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const navigate = useCallback((path: string) => {
    window.location.hash = path.startsWith('/') ? path : `/${path}`;
  }, []);
  return [route, navigate];
}

export function navigate(path: string): void {
  window.location.hash = path.startsWith('/') ? path : `/${path}`;
}

export function useEngine(): EngineSnapshot {
  return useSyncExternalStore(audioEngine.subscribe, audioEngine.getSnapshot);
}

/** Subscribes to one primitive field of the engine state, re-rendering only when it changes. */
export function useEngineValue<T extends string | number | boolean | null>(select: (s: EngineSnapshot) => T): T {
  return useSyncExternalStore(audioEngine.subscribe, () => select(audioEngine.getSnapshot()));
}

export interface AsyncState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (value: T) => void;
}

/** Runs an async loader whenever `deps` change; stale results are discarded. */
export function useAsync<T>(load: () => Promise<T>, deps: DependencyList): AsyncState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    load()
      .then((value) => !cancelled && setData(value))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { data, error, loading, reload: useCallback(() => setNonce((n) => n + 1), []), setData };
}

interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** Last value recorded as an undo step; `present` may run ahead of it while a gesture is in progress. */
  committed: T;
}

export interface Undoable<T> {
  value: T;
  set: (value: T) => void;
  undo: () => void;
  redo: () => void;
  reset: (value: T) => void;
  canUndo: boolean;
  canRedo: boolean;
}

/** State with undo/redo. Rapid changes (a fader drag) are grouped into one step after a short pause. */
export function useUndoable<T>(initial: T, groupMs = 400): Undoable<T> {
  const [h, setH] = useState<History<T>>({ past: [], present: initial, future: [], committed: initial });
  const timer = useRef<number>();

  const commit = useCallback(() => {
    setH((s) =>
      s.present === s.committed ? s : { past: [...s.past, s.committed].slice(-100), present: s.present, future: [], committed: s.present },
    );
  }, []);

  const set = useCallback(
    (value: T) => {
      setH((s) => ({ ...s, present: value }));
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(commit, groupMs);
    },
    [commit, groupMs],
  );

  const undo = useCallback(() => {
    window.clearTimeout(timer.current);
    setH((s) => {
      if (s.present !== s.committed) return { past: s.past, present: s.committed, future: [s.present, ...s.future], committed: s.committed };
      if (s.past.length === 0) return s;
      const previous = s.past[s.past.length - 1];
      return { past: s.past.slice(0, -1), present: previous, future: [s.present, ...s.future], committed: previous };
    });
  }, []);

  const redo = useCallback(() => {
    window.clearTimeout(timer.current);
    setH((s) => {
      if (s.future.length === 0) return s;
      const [next, ...rest] = s.future;
      return { past: [...s.past, s.present], present: next, future: rest, committed: next };
    });
  }, []);

  const reset = useCallback((value: T) => {
    window.clearTimeout(timer.current);
    setH({ past: [], present: value, future: [], committed: value });
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    value: h.present,
    set,
    undo,
    redo,
    reset,
    canUndo: h.past.length > 0 || h.present !== h.committed,
    canRedo: h.future.length > 0,
  };
}

/** Width and height of an element, kept up to date with a ResizeObserver. */
export function useElementSize<T extends HTMLElement>(): [RefObject<T>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** Calls `handler` on non-passive wheel events so it can preventDefault (React's onWheel is passive). */
export function useWheel<T extends HTMLElement | SVGElement>(ref: RefObject<T>, handler: (e: WheelEvent) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const listener = (e: Event) => latest.current(e as WheelEvent);
    el.addEventListener('wheel', listener, { passive: false });
    return () => el.removeEventListener('wheel', listener);
  }, [ref]);
}

/** Keyboard shortcuts that ignore typing in inputs. */
export function useShortcuts(handler: (e: KeyboardEvent) => void, enabled = true): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      latest.current(e);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [enabled]);
}

/**
 * Wheel/scroll handling for controls: converts mouse-wheel notches and trackpad pixels into whole
 * steps (one per notch), accumulating small trackpad deltas, and prevents the page from scrolling.
 */
export function useWheelSteps<T extends HTMLElement | SVGElement>(ref: RefObject<T>, onSteps: (steps: number, e: WheelEvent) => void): void {
  const residual = useRef(0);
  useWheel(ref, (e) => {
    e.preventDefault();
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const notches = e.deltaMode === 1 ? delta / 3 : e.deltaMode === 2 ? delta * 3 : delta / 100;
    residual.current -= notches;
    const steps = Math.trunc(residual.current);
    if (steps !== 0) {
      residual.current -= steps;
      onSteps(Math.max(-10, Math.min(10, steps)), e);
    }
  });
}
