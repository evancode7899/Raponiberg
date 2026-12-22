import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { cachedBuilt, jsonBody } from "@/lib/book/cache";
import { buildGoals, goalForecastOf } from "@/lib/book/reports/goals";
import { prisma } from "@/lib/db";
import { loadForecast } from "@/lib/forecast/load";
import { GOALS_KEY, normalizeGoals } from "@/lib/goals/settings";
import { putDocument } from "@/lib/savedDocument";
import { loadJsonSetting, saveJsonSetting } from "@/lib/settingsStore";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Every savings goal's progress from the Book, with when each is reached on the shared forecast. */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return jsonBody(
    await cachedBuilt(prisma, "goals", async (book) => {
      const [settings, { forecast: f, data }] = await Promise.all([loadJsonSetting(prisma, GOALS_KEY, normalizeGoals), loadForecast(prisma, book)]);
      const forecast = f ? goalForecastOf(f) : null;
      // The forecast's path goes along for the trade-off slider (lib/goals/tradeoff.ts): a what-if over it, no figure of its own.
      return { report: buildGoals(book, settings, forecast, data.profile.settings), settings, forecast };
    }),
  );
}

/** Body: { goals: [...] } in priority order. */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: GOALS_KEY,
    what: "Your savings goals",
    needs: { goals: "list" },
    load: () => loadJsonSetting(prisma, GOALS_KEY, normalizeGoals),
    save: (body) => saveJsonSetting(prisma, GOALS_KEY, body, normalizeGoals),
    audit: (saved) => ({ action: "goals_updated", payload: { goals: saved.goals.length } }),
  });
}
