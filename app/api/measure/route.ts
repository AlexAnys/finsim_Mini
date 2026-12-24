import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { evaluateSimulation } from "@/lib/services/ai.service";

/** 只作测量、不合并：用网站自己的批改代码批一次，把第一遍的引用核对结果也带回来。 */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["teacher", "admin"]);
  if (guard.error) return guard.error;
  const startedAt = Date.now();
  try {
    const result = await evaluateSimulation(guard.session.user.id, await request.json(), { settingsUserId: guard.session.user.id });
    return NextResponse.json({ ms: Date.now() - startedAt, score: (result.totalScore / result.maxScore) * 100, review: result.reviewReasons.length > 0, check: "evidenceCheck" in result ? result.evidenceCheck : null, feedback: result.feedback });
  } catch (error) {
    return NextResponse.json({ ms: Date.now() - startedAt, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
  }
}
