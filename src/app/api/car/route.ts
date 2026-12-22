import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { cachedBuilt, jsonBody } from "@/lib/book/cache";
import { garagePage } from "@/lib/car/page";
import { CAR_KEY, normalizeGarage } from "@/lib/car/settings";
import { prisma } from "@/lib/db";
import { putDocument } from "@/lib/savedDocument";
import { loadJsonSetting, saveJsonSetting } from "@/lib/settingsStore";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The garage (every car and the car log) and every figure built from it and the car charges in the statements. */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return jsonBody(
    await cachedBuilt(prisma, "car", async (book) => {
      const settings = await loadJsonSetting(prisma, CAR_KEY, normalizeGarage);
      const accounts = Object.fromEntries(book.accounts.map((a) => [a.id, a.name]));
      return { report: garagePage(book, settings), settings, accounts };
    }),
  );
}

/** Body: the whole garage (GarageSettings). */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: CAR_KEY,
    what: "The garage",
    needs: { cars: "list", entries: "list" },
    load: () => loadJsonSetting(prisma, CAR_KEY, normalizeGarage),
    save: (body) => saveJsonSetting(prisma, CAR_KEY, body, normalizeGarage),
    audit: (saved) => ({ action: "car_updated", payload: { cars: saved.cars.length, entries: saved.entries.length } }),
  });
}
