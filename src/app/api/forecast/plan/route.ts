import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { readForecastPlan, writeForecastPlan } from "@/lib/scenarios/store";
import { putDocument } from "@/lib/savedDocument";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The base case the forecast runs on and the model choices every plan shares (data/forecast-plan.json). */
export async function GET(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(readForecastPlan());
}

/** Body: the whole plan file; replaces it. Every page that reads the forecast follows (the file is in the Book's stamp). */
export async function PUT(request: NextRequest) {
  if (!checkApiAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return putDocument(request, {
    key: "forecast-plan",
    what: "The base case",
    needs: { base: "map", model: "map" },
    load: () => readForecastPlan(),
    save: (body) => writeForecastPlan(body),
    audit: () => ({ action: "forecast_plan_updated", payload: {} }),
  });
}
