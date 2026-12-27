import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { promoteMemory } from "@/lib/devapi/memory";
import { r2Configured } from "@/lib/r2-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Promotes thumbs-up conversations into the `memory-learned` pack. */
export async function POST(request: Request): Promise<NextResponse> {
  const admin = requireAdmin(request.headers);
  if (!admin.ok) {
    return NextResponse.json(
      {
        error: {
          code: admin.status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED",
          message: admin.message ?? "Admin access denied.",
        },
      },
      { status: admin.status },
    );
  }
  if (!r2Configured()) {
    return NextResponse.json(
      { error: { code: "R2_NOT_CONFIGURED", message: "Set the R2_* variables first." } },
      { status: 503 },
    );
  }

  let limit: number | undefined;
  try {
    const body = (await request.json()) as { limit?: unknown };
    if (typeof body.limit === "number") limit = body.limit;
  } catch {
    limit = undefined;
  }

  try {
    const result = await promoteMemory({ limit });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[minch] promote failed:", error);
    return NextResponse.json(
      { error: { code: "PROMOTE_FAILED", message: (error as Error).message } },
      { status: 500 },
    );
  }
}
