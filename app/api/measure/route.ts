import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/guards";
import { aiGenerateJSON, evaluateSimulation } from "@/lib/services/ai.service";
import { createRubricEvaluationSchema } from "@/lib/services/ai-grade-validation";

/** 只作测量、不合并：指定模型，用网站自己的批改和生成代码各跑一次；不换备用模型，出错照实返回。 */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["teacher", "admin"]);
  if (guard.error) return guard.error;
  const { kind, model, data } = await request.json();
  const userId = guard.session.user.id;
  const attemptErrors: string[] = [];
  const options = {
    settingsUserId: userId, allowFallback: false, alreadyCounted: true,
    runtimeSetting: { provider: "deepseek", model, thinking: "disabled" as const },
    onAttemptError: (message: string) => { attemptErrors.push(message.replace(/\s+/g, " ").slice(0, 160)); },
  };
  const startedAt = Date.now();
  const done = (body: object) => NextResponse.json({ ms: Date.now() - startedAt, attemptErrors, ...body });
  try {
    if (kind === "simulation") {
      const result = await evaluateSimulation(userId, data, options);
      return done({ score: (result.totalScore / result.maxScore) * 100, review: result.reviewReasons.length > 0, retried: "evidenceCheck" in result ? result.evidenceCheck.retried : null, feedback: result.feedback });
    }
    if (kind === "subjective") {
      const result = await aiGenerateJSON("subjectiveGrade", userId, data.systemPrompt, data.userPrompt, createRubricEvaluationSchema(data.rubric), 2, options);
      return done({ score: result.rubricBreakdown.reduce((sum, row) => sum + row.score, 0), feedback: result.feedback });
    }
    const text = await aiGenerateJSON(kind as Parameters<typeof aiGenerateJSON>[0], userId, data.systemPrompt, data.userPrompt, z.any(), data.maxRetries, { ...options, ...(data.maxOutputTokens ? { maxOutputTokens: data.maxOutputTokens } : {}) });
    return done({ output: text });
  } catch (error) {
    return done({ error: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
  }
}
