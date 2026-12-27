/**
 * GET /api/plans — public pricing tiers in ETB.
 */

import { NextResponse } from "next/server";
import { planList } from "@/lib/devapi/plans";

export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  return NextResponse.json(
    {
      currency: "ETB",
      note: "Prices are indicative and pending final confirmation.",
      plans: planList(),
    },
    { headers: { "Cache-Control": "public, max-age=600" } },
  );
}
