import { NextResponse } from "next/server";
import { z } from "zod";
import { storeFeedback } from "@/lib/conversation-store";
import { UI_LANGUAGES } from "@/lib/language";
import { databaseConfigured } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const feedbackSchema = z.object({
  conversationId: z.string().min(8).max(64),
  messageId: z.string().min(8).max(64).optional(),
  sessionId: z.string().min(8).max(100).optional(),
  rating: z.enum(["up", "down"]),
  language: z.enum(UI_LANGUAGES).default("auto"),
  comment: z.string().trim().max(2000).optional(),
});

export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: "Request body must be valid JSON." } },
      { status: 400 },
    );
  }

  const parsed = feedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_REQUEST",
          message: "Invalid feedback payload.",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      { status: 400 },
    );
  }

  const result = await storeFeedback(parsed.data);
  if (!result.stored) {
    return NextResponse.json(
      {
        stored: false,
        reason: databaseConfigured ? "conversation-not-found" : "database-not-configured",
      },
      { status: databaseConfigured ? 404 : 202 },
    );
  }

  return NextResponse.json({ stored: true, id: result.id }, { status: 201 });
}
