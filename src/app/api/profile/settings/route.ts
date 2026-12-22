import { AUDIT_ACTOR_APP, logAuditEvent } from "@/lib/audit/logAuditEvent";
import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { prisma } from "@/lib/db";
import { loadProfileSettings, saveProfileSettings } from "@/lib/profile/settings";
import { loadForecast } from "@/lib/forecast/load";
import { keepForecast } from "@/lib/forecast/snapshots";
import { putDocument } from "@/lib/savedDocument";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await loadProfileSettings(prisma));
}

/**
 * Body: any part of the financial-profile settings (birth years, one-off tags, FIRE
 * assumptions); fields left out keep their stored values.
 */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: "profile-settings",
    what: "These settings",
    partial: true,
    load: () => loadProfileSettings(prisma),
    save: (body) => saveProfileSettings(prisma, body),
    audit: (saved) => ({ action: "financial_profile_updated", payload: { oneOffs: Object.keys(saved.oneOffs).length, nonRecurringCategories: saved.nonRecurringCategories.length } }),
    // Saved drivers: the forecast they make is kept as it stands (forecast/snapshots.ts), when it moved.
    after: async (_, body) => {
      if (!("outlook" in body)) return;
      try {
        const { forecast } = await loadForecast(prisma);
        const snap = forecast ? keepForecast(forecast, { reason: "drivers saved", now: new Date() }) : null;
        if (snap) await logAuditEvent({ action: "forecast_kept", actor: AUDIT_ACTOR_APP, payload: { id: snap.id, months: snap.months.length } });
      } catch (e) {
        console.error("Keeping the forecast failed:", e instanceof Error ? e.message : e);
      }
    },
  });
}
