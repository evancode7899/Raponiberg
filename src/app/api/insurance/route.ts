import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { dataStamp, stampTag } from "@/lib/book/cache";
import { prisma } from "@/lib/db";
import { INSURANCE_NOTES_KEY, normalizeInsuranceNotes } from "@/lib/insurance/notes";
import { loadInsurancePage } from "@/lib/insurance/page";
import { putDocument } from "@/lib/savedDocument";
import { loadJsonSetting, saveJsonSetting } from "@/lib/settingsStore";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Every life insurance policy found in the statements folder, with its premiums from the statements (lib/insurance). */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    // The stamp of the data read, taken before reading it: a change during the read makes it stale, never newer.
    const stamp = dataStamp();
    return NextResponse.json(await loadInsurancePage(prisma), { headers: { "x-data-stamp": stampTag(stamp) } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not read the insurance documents" }, { status: 500 });
  }
}

/** Body: the owner's notes on every policy (InsuranceNotes: beneficiaries and a note, by policy number). */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: INSURANCE_NOTES_KEY,
    what: "Your policy notes",
    needs: { policies: "map" },
    load: () => loadJsonSetting(prisma, INSURANCE_NOTES_KEY, normalizeInsuranceNotes),
    save: (body) => saveJsonSetting(prisma, INSURANCE_NOTES_KEY, body, normalizeInsuranceNotes),
    // Names stay in the setting; the payload only says how many policies have notes.
    audit: (saved) => ({ action: "insurance_notes_updated", payload: { policies: Object.keys(saved.policies).length } }),
  });
}
