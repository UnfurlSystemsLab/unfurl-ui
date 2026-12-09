import { useEffect, useState } from "react";
import { pollDelayMs } from "./history.js";

/** The state of one read: loading, its value, or its failure. */
export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: T }
  | { readonly state: "failed"; readonly error: unknown };

/**
 * Hook: one read, redone when its key changes. A late answer for an earlier key is dropped, so a screen never shows
 * another reference's data.
 */
export function useLoad<T>(key: string, load: () => Promise<T>): Loaded<T> {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly value: Loaded<T> }>({ key, value: { state: "loading" } });
  useEffect(() => {
    let current = true;
    setLoaded({ key, value: { state: "loading" } });
    load().then(value => { if (current) setLoaded({ key, value: { state: "loaded", value } }); },
      error => { if (current) setLoaded({ key, value: { state: "failed", error } }); });
    return () => { current = false; };
    // The key names the read; `load` is recreated on every render and is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return loaded.key === key ? loaded.value : { state: "loading" };
}

/** A run being watched: its latest value, whether a refresh is pending, and the failure that stopped refreshing. */
export type WatchedRun<T> = Loaded<T> & { readonly refreshing: boolean; readonly refreshError?: unknown; readonly retry: () => void };

/**
 * Hook: reads a run, and while it is not terminal reads it again with backoff ({@link pollDelayMs}). Refreshing stops at
 * a terminal status, on unmount, or when a refresh fails; the last good value stays shown with that failure, and `retry`
 * starts again.
 */
export function useWatchedRun<T>(key: string, load: () => Promise<T>, isTerminal: (value: T) => boolean): WatchedRun<T> {
  const [state, setState] = useState<{ readonly key: string; readonly value: Loaded<T>; readonly refreshing: boolean; readonly refreshError?: unknown }>(
    { key, value: { state: "loading" }, refreshing: false });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: T | undefined;
    setState(previous => previous.key === key ? { ...previous, refreshError: undefined } : { key, value: { state: "loading" }, refreshing: false });
    const read = (attempt: number) => {
      load().then(value => {
        if (!active) return;
        last = value;
        const terminal = isTerminal(value);
        setState({ key, value: { state: "loaded", value }, refreshing: !terminal });
        if (!terminal) timer = setTimeout(() => read(attempt + 1), pollDelayMs(attempt));
      }, error => {
        if (!active) return;
        setState(last === undefined ? { key, value: { state: "failed", error }, refreshing: false }
          : { key, value: { state: "loaded", value: last }, refreshing: false, refreshError: error });
      });
    };
    read(0);
    return () => { active = false; if (timer !== undefined) clearTimeout(timer); };
    // The key and the retry generation name the watch; `load` and `isTerminal` are recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, generation]);
  const value: Loaded<T> = state.key === key ? state.value : { state: "loading" };
  return { ...value, refreshing: state.key === key && state.refreshing,
    ...(state.key === key && state.refreshError !== undefined ? { refreshError: state.refreshError } : {}),
    retry: () => setGeneration(current => current + 1) };
}
