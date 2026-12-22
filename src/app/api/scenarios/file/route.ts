import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import type { HomeBudgetInputs } from "@/lib/home-budget/homeBudgetModel";
import { readPageInputs } from "@/lib/pageInputs";
import { buyDefaults } from "@/lib/scenarios/facts";
import { readScenarios, writeScenarios } from "@/lib/scenarios/store";
import type { BuyHome, ScenarioFile } from "@/lib/scenarios/types";
import { putDocument } from "@/lib/savedDocument";
import { SCENARIOS_QUEUE, scenarioChanges } from "@/lib/scenarios/audit";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export type ScenariosFileBody = { file: ScenarioFile; buy: Omit<BuyHome, "at"> };

/** The saved scenarios (data/scenarios.json), and a purchase's starting figures from the Home budget page's inputs. */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body: ScenariosFileBody = { file: readScenarios(), buy: buyDefaults(readPageInputs("pf-home-budget-inputs") as Partial<HomeBudgetInputs> | null) };
  return NextResponse.json(body);
}

/** Body: the whole scenario file; replaces it. */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: SCENARIOS_QUEUE,
    what: "Your scenarios",
    needs: { scenarios: "list", compare: "list" },
    load: () => readScenarios(),
    save: (body) => writeScenarios(body),
    // Saved as the owner edits, so an edit isn't in the audit trail; a scenario removed is, whole, so it can be brought back.
    audit: (saved, before) => scenarioChanges(before, saved),
  });
}
