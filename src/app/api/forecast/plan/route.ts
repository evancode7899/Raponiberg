import { checkApiAuth } from "@/lib/auth/checkApiSecret";
import { readForecastPlan, writeForecastPlan } from "@/lib/scenarios/store";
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
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Expected the plan file" }, { status: 400 });
  try {
    return NextResponse.json(writeForecastPlan(body));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save" }, { status: 400 });
  }
}
