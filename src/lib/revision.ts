/**
 * A short fingerprint of a saved document, the same in the browser and on the server. A page
 * that saves a whole document sends the fingerprint of the copy it loaded; the server saves
 * only if that is still what's stored (lib/savedDocument.ts), so a tab left open can't write
 * its old copy over a newer one. It detects change; it isn't a security hash.
 */

export const BASE_REVISION_HEADER = "x-base-revision";

/** JSON with every object's keys in order and undefined left out, so two copies of one document read alike. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => stable(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** cyrb53: 53 bits, plenty to tell two versions of one small document apart. */
export function revisionOf(doc: unknown): string {
  const text = stable(doc);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The parts of a document a partial save replaces: what it loaded of the fields it sends. */
export function partOf<T extends object>(doc: T, sent: object): Partial<T> {
  return Object.fromEntries(Object.keys(sent).map((k) => [k, (doc as Record<string, unknown>)[k]])) as Partial<T>;
}
