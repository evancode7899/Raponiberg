import type { Prisma } from "@prisma/client";
import type { AuditAction } from "../audit/logAuditEvent.ts";
import type { ScenarioFile } from "./types.ts";

/** data/scenarios.json's queue (lib/savedDocument.ts): the Scenarios page and FIRE both write it. */
export const SCENARIOS_QUEUE = "scenarios";

/** The audit entry for a save that added or removed a scenario, each one removed kept whole; null for an edit. */
export function scenarioChanges(before: ScenarioFile, after: ScenarioFile): { action: AuditAction; payload: Record<string, Prisma.InputJsonValue> } | null {
  const had = new Set(before.scenarios.map((s) => s.id));
  const has = new Set(after.scenarios.map((s) => s.id));
  const removed = before.scenarios.filter((s) => !has.has(s.id));
  const added = after.scenarios.filter((s) => !had.has(s.id)).map((s) => s.id);
  return removed.length || added.length ? { action: "scenarios_added_or_removed", payload: { removed: removed as unknown as Prisma.InputJsonValue, added } } : null;
}
