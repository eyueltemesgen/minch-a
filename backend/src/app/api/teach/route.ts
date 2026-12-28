import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { listUnanswered, loadLearnedEntries, markUnansweredResolved, recordLearnedEntry } from "@/lib/devapi/learned";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface TeachBody {
  question?: unknown;
  answer?: unknown;
  language?: unknown;
  title?: unknown;
  questionId?: unknown;
}

/** The queue, for the offline teacher CLI (`scripts/teacher-generate.mjs`). */
export async function GET(request: NextRequest): Promise<Response> {
  const admin = requireAdmin(request.headers);
  if (!admin.ok) {
    return NextResponse.json(
      { error: { code: admin.status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED", message: admin.message } },
      { status: admin.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  const limit = Math.max(1, Math.min(Number(request.nextUrl.searchParams.get("limit") ?? 100) || 100, 500));
  const [queue, learned] = await Promise.all([listUnanswered(limit), loadLearnedEntries()]);
  return NextResponse.json(
    { queue, learned: learned.length, generatedAt: new Date().toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Publish one taught answer.
 *
 * Writes the entry to R2 (`memory/learned/`), republishes the `memory-learned`
 * pack, drops the question from the unanswered queue and invalidates the
 * in-process learned cache, so the answer is live on the next query without a
 * redeploy.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const admin = requireAdmin(request.headers);
  if (!admin.ok) {
    return NextResponse.json(
      { error: { code: admin.status === 401 ? "UNAUTHORIZED" : "ADMIN_DISABLED", message: admin.message } },
      { status: admin.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: TeachBody;
  try {
    body = (await request.json()) as TeachBody;
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: "Request body must be JSON." } },
      { status: 400 },
    );
  }

  const question = typeof body.question === "string" ? body.question.trim() : "";
  const answer = typeof body.answer === "string" ? body.answer.trim() : "";
  const language = typeof body.language === "string" && body.language ? body.language : "auto";
  const title = typeof body.title === "string" ? body.title : undefined;
  const questionId = typeof body.questionId === "string" ? body.questionId : undefined;

  if (question.length < 4) {
    return NextResponse.json(
      { error: { code: "QUESTION_REQUIRED", message: "A question of at least 4 characters is required." } },
      { status: 400 },
    );
  }
  if (answer.length < 20) {
    return NextResponse.json(
      { error: { code: "ANSWER_TOO_SHORT", message: "An answer of at least 20 characters is required." } },
      { status: 400 },
    );
  }

  try {
    const entry = await recordLearnedEntry({ question, answer, language, title, sourceQuestionId: questionId });
    const resolved = questionId ? await markUnansweredResolved(questionId, entry.id) : false;
    return NextResponse.json(
      {
        ok: true,
        id: entry.id,
        title: entry.title,
        language: entry.language,
        resolved,
        live: true,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: {
          code: "TEACH_FAILED",
          message: error instanceof Error ? error.message : "Could not store the answer.",
        },
      },
      { status: 502 },
    );
  }
}
