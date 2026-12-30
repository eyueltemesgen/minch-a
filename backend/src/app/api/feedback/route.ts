import { NextResponse } from "next/server";
import { z } from "zod";
import { storeFeedback } from "@/lib/conversation-store";
import { UI_LANGUAGES } from "@/lib/language";
import { databaseConfigured } from "@/lib/prisma";
import { recordRating } from "@/lib/devapi/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const feedbackSchema = z.object({
  conversationId: z.string().min(8).max(64),
  messageId: z.string().min(8).max(64).optional(),
  sessionId: z.string().min(8).max(100).optional(),
  rating: z.enum(["up", "down"]),
  language: z.enum(UI_LANGUAGES).default("auto"),
  comment: z.string().trim().max(2000).optional(),
  promptText: z.string().max(8000).optional(),
  responseText: z.string().max(8000).optional(),
  model: z.string().max(120).optional(),
  provider: z.string().max(40).optional(),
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

  // Without Postgres the rating still matters: it is the signal that promotes a
  // conversation into the learned pack. Store it beside the exchange in R2.
  if (!result.stored && parsed.data.messageId) {
    const stored = await recordRating({
      ts: new Date().toISOString(),
      messageId: parsed.data.messageId,
      rating: parsed.data.rating,
      comment: parsed.data.comment,
    });
    if (stored) {
      return NextResponse.json({ stored: true, storage: "r2" }, { status: 201 });
    }
  }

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
