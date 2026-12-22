import { NextResponse, type NextRequest } from "next/server";
import { AUDIT_ACTOR_APP, logAuditEvent, type AuditAction } from "./audit/logAuditEvent.ts";
import { BASE_REVISION_HEADER, partOf, revisionOf } from "./revision.ts";
import type { Prisma } from "@prisma/client";

/**
 * Every "PUT the whole document" route (goals, the garage, targets, the tax profile, the
 * forecast's plan…). Three things could lose the owner's entries here, and each is refused:
 *
 * - a tab left open saving its old copy over a newer one: the save names the version it was
 *   made from (lib/revision.ts), and one made from any other is a 409;
 * - two saves arriving together: check and write run one at a time per document;
 * - a body without its lists ({}, [], a cut-off request), which a normalizer would read as
 *   "nothing entered": a 400.
 */

const queues = new Map<string, Promise<unknown>>();

/** Runs `f` once every earlier call for `key` is done. */
export function oneAtATime<T>(key: string, f: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(f, f);
  const settled = run.catch(() => {});
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

type Kind = "list" | "map";
const kindOf = (v: unknown): Kind | "other" => (Array.isArray(v) ? "list" : v && typeof v === "object" ? "map" : "other");

export const changedElsewhere = (what: string) => `${what} changed in another tab or window after this page loaded, so nothing was saved here. Reload the page to see the latest, then make your change again.`;

/** The base-version check alone, for a document saved some other way: the 409 to send, or null. */
export function staleBase(request: NextRequest, current: unknown, what: string): NextResponse | null {
  const base = request.headers.get(BASE_REVISION_HEADER);
  if (base == null) return NextResponse.json({ error: "This page is from before the app was updated. Reload it, then make your change again." }, { status: 428 });
  return base === revisionOf(current) ? null : NextResponse.json({ error: changedElsewhere(what) }, { status: 409 });
}

export async function putDocument<T extends object>(
  request: NextRequest,
  o: {
    /** One queue per document. */
    key: string;
    /** The document in a sentence: "Your savings goals". */
    what: string;
    /** The lists and maps a whole document always carries. */
    needs?: { [K in keyof T & string]?: Kind };
    /** The body holds only the fields to replace: each must be a field of the document, of its kind. */
    partial?: boolean;
    load: () => Promise<T> | T;
    save: (body: object) => Promise<T> | T;
    audit: (saved: T, before: T) => { action: AuditAction; payload: Record<string, Prisma.InputJsonValue> } | null;
    /** After the save and its audit entry. */
    after?: (saved: T, body: object) => Promise<void>;
  },
): Promise<NextResponse> {
  const body: unknown = await request.json().catch(() => null);
  const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
  if (kindOf(body) !== "map") return bad(`Expected ${o.what.toLowerCase()}`);
  const sent = body as Record<string, unknown>;
  for (const [k, kind] of Object.entries(o.needs ?? {})) if (kindOf(sent[k]) !== kind) return bad(`The save was missing "${k}", so nothing was changed. Reload the page and try again.`);
  return oneAtATime(o.key, async () => {
    const before = await o.load();
    if (o.partial) {
      const doc = before as Record<string, unknown>;
      if (!Object.keys(sent).length) return bad("Nothing to save");
      for (const k of Object.keys(sent)) if (kindOf(doc[k]) !== "other" && kindOf(sent[k]) !== kindOf(doc[k])) return bad(`"${k}" came through empty or damaged, so nothing was changed. Reload the page and try again.`);
    }
    const current = o.partial ? partOf(before, sent) : before;
    const stale = staleBase(request, current, o.what);
    // The same save sent twice (a double click) already is what's stored.
    if (stale) return stale.status === 409 && revisionOf(sent) === revisionOf(current) ? NextResponse.json(before) : stale;
    let saved: T;
    try {
      saved = await o.save(sent);
    } catch (e) {
      return bad(e instanceof Error ? e.message : "Could not save");
    }
    const event = o.audit(saved, before);
    if (event) await logAuditEvent({ ...event, actor: AUDIT_ACTOR_APP, before, after: saved });
    await o.after?.(saved, sent);
    return NextResponse.json(saved);
  });
}
