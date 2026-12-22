"use client";

import { BASE_REVISION_HEADER, revisionOf } from "@/lib/revision";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const STORAGE_KEY = "pf-api-secret";

/**
 * The last answer to each GET, kept for this tab, so a page opened again draws at once
 * from what it showed last time while its usual load refreshes it. Anything that writes
 * (a non-GET call, notifyLedgerChanged) clears it, so an edit is never followed by old
 * figures.
 */
const responses = new Map<string, { text: string; data: unknown; stamp: string | null }>();

/** The last answer to a GET of `path` in this tab, or null. Seeds a page's first draw. */
export function cachedResponse<T>(path: string): T | null {
  return (responses.get(path)?.data as T | undefined) ?? null;
}

/** The data tag (x-data-stamp) of the last answer to a GET of `path`: which data that answer was built from. */
export function stampOf(path: string): string | null {
  return responses.get(path)?.stamp ?? null;
}

/** The data tag (x-data-stamp) of the latest answer this tab got: what the figures on screen were built from. */
let dataStampSeen: string | null = null;
export const lastDataStamp = () => dataStampSeen;
const stampListeners = new Set<(stamp: string) => void>();
/** Calls `f` each time an answer arrives built from different data than the last one; returns an unsubscribe. */
export function onDataStamp(f: (stamp: string) => void): () => void {
  stampListeners.add(f);
  return () => void stampListeners.delete(f);
}

/**
 * An answer the server sent with the page itself (FirstData): kept as if this tab had asked
 * for it, so the page draws at once and its next ask finds the same text and stamp. Returns
 * the data. Never replaces a fresher answer this tab already has.
 */
export function seedResponse<T>(first: { path: string; body: string; stamp: string } | null | undefined): T | null {
  if (!first) return null;
  // On the server: the data for this one render, never kept (the map would be shared by every request).
  if (typeof window === "undefined") {
    try {
      return JSON.parse(first.body) as T;
    } catch {
      return null;
    }
  }
  const had = responses.get(first.path);
  if (had) return had.data as T;
  let data: T;
  try {
    data = JSON.parse(first.body) as T;
  } catch {
    return null;
  }
  responses.set(first.path, { text: first.body, data, stamp: first.stamp });
  if (first.stamp !== dataStampSeen) {
    dataStampSeen = first.stamp;
    for (const f of stampListeners) f(first.stamp);
  }
  return data;
}

export function clearCachedResponses() {
  responses.clear();
}

/** What a page says when nothing answered at all (the browser's own words are "Failed to fetch"). */
export const NO_ANSWER = "The app isn't answering. Check that it's still running, then reload the page.";

/**
 * Saves of one document that can follow each other faster than they're answered (a click
 * after a click, saving as you type): one at a time, each made from what the one before it
 * saved, so a page never reads its own earlier save as another tab's.
 */
export function useSaveQueue<T>(send: (next: T, base: T) => Promise<T>): (next: T, base: T) => Promise<T> {
  const last = useRef<Promise<T> | null>(null);
  return useCallback(
    (next: T, base: T) => {
      const run = last.current
        ? last.current.then(
            (saved) => send(next, saved),
            () => send(next, base),
          )
        : send(next, base);
      last.current = run;
      const done = () => {
        if (last.current === run) last.current = null;
      };
      run.then(done, done);
      return run;
    },
    [send],
  );
}

/** Headers for a plain fetch outside useApi: the API secret entered this session, if any. */
export function apiSecretHeaders(): Record<string, string> {
  try {
    const s = sessionStorage.getItem(STORAGE_KEY)?.trim();
    return s ? { "x-api-secret": s } : {};
  } catch {
    return {};
  }
}

/**
 * Fetch helper for the local API. When the server requires API_SECRET, the
 * secret is entered once per browser session and sent on every request.
 */
export function useApi(requiresApiSecret: boolean) {
  const [secret, setSecretState] = useState("");
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read after mount: sessionStorage doesn't exist in the server render (hydration-safe)
      setSecretState(sessionStorage.getItem(STORAGE_KEY) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, []);
  const setSecret = useCallback((s: string) => {
    setSecretState(s);
    try {
      sessionStorage.setItem(STORAGE_KEY, s);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const ready = !requiresApiSecret || secret.trim().length > 0;

  const call = useCallback(
    /** `base`: the copy of a saved document this page loaded, which `json` replaces (lib/revision.ts); the save is refused if it has changed since. */
    async <T,>(path: string, { base, json, ...init }: RequestInit & { json?: unknown; base?: unknown } = {}): Promise<T> => {
      const headers = new Headers(init.headers);
      if (base !== undefined) headers.set(BASE_REVISION_HEADER, revisionOf(base));
      if (requiresApiSecret && secret.trim()) headers.set("x-api-secret", secret.trim());
      let body = init.body;
      if (json !== undefined) {
        headers.set("Content-Type", "application/json");
        body = JSON.stringify(json);
      }
      const isRead = (init.method ?? "GET").toUpperCase() === "GET";
      if (!isRead) responses.clear();
      const res = await fetch(path, { ...init, headers, body }).catch((e: unknown) => {
        // Called off by the page itself: passed on as it is.
        throw e instanceof TypeError ? new Error(NO_ANSWER) : e;
      });
      const text = await res.text().catch(() => "");
      const stamp = res.headers.get("x-data-stamp");
      if (isRead && res.ok) {
        if (stamp && stamp !== dataStampSeen) {
          dataStampSeen = stamp;
          for (const f of stampListeners) f(stamp);
        }
      }
      const prior = isRead ? responses.get(path) : undefined;
      // An unchanged answer hands back the same object, so the page doesn't redraw.
      if (res.ok && prior && prior.text === text) {
        prior.stamp = stamp;
        return prior.data as T;
      }
      let data: (T & { error?: string }) | null = null;
      try {
        data = JSON.parse(text) as T & { error?: string };
      } catch {
        /* not JSON */
      }
      if (res.status === 401) throw new Error("Unauthorized — check your access secret.");
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
      if (isRead) responses.set(path, { text, data, stamp });
      else responses.clear();
      return data as T;
    },
    [requiresApiSecret, secret],
  );

  // Stable identity: pages list `api` as an effect dependency, so a fresh object on
  // every render would refetch forever.
  return useMemo(() => ({ call, ready, secret, setSecret, requiresApiSecret }), [call, ready, secret, setSecret, requiresApiSecret]);
}

export type Api = ReturnType<typeof useApi>;
