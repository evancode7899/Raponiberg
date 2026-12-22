import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { prisma } from "@/lib/db";
import { loadTaxProfile, saveTaxProfile } from "@/lib/tax/profile";
import { putDocument } from "@/lib/savedDocument";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await loadTaxProfile(prisma));
}

/** Body: the whole tax profile (household, dependents, per-year inputs). */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: "tax-profile",
    what: "Your tax profile",
    needs: { persons: "list", dependents: "list", years: "map" },
    load: () => loadTaxProfile(prisma),
    save: (body) => saveTaxProfile(prisma, body),
    audit: (saved) => ({ action: "tax_profile_updated", payload: { years: Object.keys(saved.years) } }),
  });
}
