import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { loadBudget, saveBudget } from "@/lib/budget/settings";
import { prisma } from "@/lib/db";
import { putDocument } from "@/lib/savedDocument";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The owner's monthly spending targets by category (see src/lib/budget/settings.ts). */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await loadBudget(prisma));
}

/** Body: { targets: { [category]: cents } } — replaces every target. */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: "budget",
    what: "Your spending targets",
    needs: { targets: "map" },
    load: () => loadBudget(prisma),
    save: (body) => saveBudget(prisma, body),
    audit: (saved) => ({ action: "spending_budget_updated", payload: { categories: Object.keys(saved.targets).length } }),
  });
}
