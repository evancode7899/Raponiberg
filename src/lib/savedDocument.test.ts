import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { BASE_REVISION_HEADER, partOf, revisionOf } from "./revision";

const logged = vi.hoisted(() => [] as { action: string; payload?: unknown }[]);
vi.mock("./audit/logAuditEvent.ts", () => ({ AUDIT_ACTOR_APP: "app", logAuditEvent: async (e: { action: string }) => void logged.push(e) }));

import { putDocument } from "./savedDocument";
import { scenarioChanges } from "./scenarios/audit";

type Doc = { goals: { id: string; amount?: number }[]; note?: string };
let stored: Doc;
const load = async () => structuredClone(stored);
const save = async (b: object) => {
  // Slow enough that two saves at once would overlap.
  await new Promise((r) => setTimeout(r, 5));
  return (stored = structuredClone(b) as Doc);
};
const put = (body: unknown, base: unknown, partial = false) =>
  putDocument<Doc>(new NextRequest("http://localhost/api/x", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body), headers: base === undefined ? {} : { [BASE_REVISION_HEADER]: revisionOf(base) } }), {
    key: "test",
    what: "Your savings goals",
    ...(partial ? { partial } : { needs: { goals: "list" as const } }),
    load,
    save: partial ? async (b) => save({ ...stored, ...b }) : save,
    audit: () => ({ action: "goals_updated", payload: {} }),
  });

beforeEach(() => {
  stored = { goals: [{ id: "a", amount: 1 }], note: "n" };
  logged.length = 0;
});

describe("a document's fingerprint", () => {
  it("is the same whatever order its keys are in, and after a trip through JSON", () => {
    expect(revisionOf({ a: 1, b: [{ c: 2, d: undefined }] })).toBe(revisionOf(JSON.parse('{"b":[{"c":2}],"a":1}')));
    expect(revisionOf({ a: 1 })).not.toBe(revisionOf({ a: 2 }));
    expect(revisionOf([1, 2])).not.toBe(revisionOf([2, 1]));
    expect(revisionOf(null)).not.toBe(revisionOf({}));
  });
});

describe("saving a whole document", () => {
  it("saves over the version it was made from, with an audit entry", async () => {
    const res = await put({ goals: [{ id: "b" }] }, stored);
    expect(res.status).toBe(200);
    expect(stored.goals).toEqual([{ id: "b" }]);
    expect(logged.map((e) => e.action)).toEqual(["goals_updated"]);
  });

  it("refuses a tab's old copy, and says what to do", async () => {
    const old = structuredClone(stored);
    await put({ goals: [{ id: "a" }, { id: "b" }] }, old);
    const res = await put({ goals: [] }, old);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/changed in another tab.*Reload/);
    expect(stored.goals).toHaveLength(2);
    expect(logged).toHaveLength(1);
  });

  it("lets only one of two saves made from the same version through", async () => {
    const res = await Promise.all([put({ goals: [{ id: "b" }] }, stored), put({ goals: [{ id: "c" }] }, stored)]);
    expect(res.map((r) => r.status)).toEqual([200, 409]);
    expect(stored.goals).toEqual([{ id: "b" }]);
  });

  it("answers the same save sent twice as saved", async () => {
    const was = structuredClone(stored);
    const res = await Promise.all([put({ goals: [{ id: "b" }] }, was), put({ goals: [{ id: "b" }] }, was)]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(logged).toHaveLength(1);
  });

  it("never reads a body without its list as nothing entered", async () => {
    for (const body of [{}, [], "", "null", { goals: null }, { goals: {} }, { note: "x" }]) expect((await put(body, stored)).status, JSON.stringify(body)).toBe(400);
    expect(stored.goals).toHaveLength(1);
  });

  it("refuses a page from before saves named their version", async () => {
    expect((await put({ goals: [] }, undefined)).status).toBe(428);
    expect(stored.goals).toHaveLength(1);
  });

  it("checks a partial save against only the fields it sends", async () => {
    const loaded = structuredClone(stored);
    stored.note = "changed elsewhere";
    const body = { goals: [{ id: "b" }] };
    expect((await put(body, partOf(loaded, body), true)).status).toBe(200);
    expect(stored).toEqual({ goals: [{ id: "b" }], note: "changed elsewhere" });
    expect((await put({ goals: null }, { goals: stored.goals }, true)).status).toBe(400);
    expect((await put({}, {}, true)).status).toBe(400);
  });
});

describe("the scenarios' audit entry", () => {
  const file = (...ids: string[]) => ({ version: 1, compare: [], scenarios: ids.map((id) => ({ id, name: id })) }) as unknown as Parameters<typeof scenarioChanges>[0];
  it("keeps a removed scenario whole, and skips an edit", () => {
    expect(scenarioChanges(file("a", "b"), file("b", "c"))).toEqual({ action: "scenarios_added_or_removed", payload: { removed: [{ id: "a", name: "a" }], added: ["c"] } });
    expect(scenarioChanges(file("a"), file("a"))).toBeNull();
  });
});
