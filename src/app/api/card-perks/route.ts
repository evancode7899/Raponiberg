import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { jsonBody } from "@/lib/book/cache";
import { cachedCardPerksAnswer } from "@/lib/cardPerks/page";
import { CARD_PERKS_KEY, normalizeCardPerks } from "@/lib/cardPerks/settings";
import { prisma } from "@/lib/db";
import { putDocument } from "@/lib/savedDocument";
import { loadJsonSetting, saveJsonSetting } from "@/lib/settingsStore";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Each credit card's annual fee against its rewards, perks and offers for one year (?year=, default this year), and the owner's choices behind it. */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const y = Number(request.nextUrl.searchParams.get("year"));
  const year = Number.isInteger(y) && y >= 1990 && y <= 2200 ? y : undefined;
  // The stamp of the data read, taken before reading it: a change during the read makes it stale, never newer.
  return jsonBody(await cachedCardPerksAnswer(prisma, year));
}

/** Body: the owner's choices (CardPerksSettings): products, point values, hidden cards. */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: CARD_PERKS_KEY,
    what: "Your card choices",
    needs: { cards: "map", pointValues: "map" },
    load: () => loadJsonSetting(prisma, CARD_PERKS_KEY, normalizeCardPerks),
    save: (body) => saveJsonSetting(prisma, CARD_PERKS_KEY, body, normalizeCardPerks),
    audit: (saved) => ({ action: "card_perks_updated", payload: { cards: Object.keys(saved.cards).length, pointValues: Object.keys(saved.pointValues).length } }),
  });
}
