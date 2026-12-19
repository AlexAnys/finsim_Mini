import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { assertSubmissionReadable } from "@/lib/auth/resource-access";
import {
  getSubmissionById,
  updateSubmissionGrade,
} from "@/lib/services/submission.service";
import { logAuditEvent } from "@/lib/services/audit.service";
import { rubricBreakdownSchema } from "@/lib/validators/submission.schema";
import { success, validationError, handleServiceError, notFound } from "@/lib/api-utils";
import { z } from "zod";

// PR-FIX-3 C1: 加 feedback + rubricBreakdown 让手工批改持久化分维度评语
const manualGradeSchema = z.object({
  score: z.number().min(0),
  maxScore: z.number().min(0),
  feedback: z.string().optional(),
  rubricBreakdown: z.array(rubricBreakdownSchema).optional(),
  // 批改界面看到的处理状态：带上时服务层锁行核对，变了就 409；不带照原规则写
  expectedStatus: z.enum(["submitted", "grading", "graded", "failed"]).optional(),
}).refine(data => data.maxScore > 0 && data.score <= data.maxScore, { message: "分数必须在 0 到满分之间" });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    await assertSubmissionReadable(id, {
      id: user.id,
      role: user.role,
      classId: user.classId,
    });

    const body = await request.json();
    const parsed = manualGradeSchema.safeParse(body);
    if (!parsed.success) {
      return validationError("请求参数错误", parsed.error.flatten());
    }

    // PR-FIX-3 C1: 当 feedback / rubricBreakdown 提供时 merge 到现有 evaluation
    // （AI 已批改后教师手工修订场景：保留 conceptTags / 其他字段）
    let mergedEvaluation: Record<string, unknown> | undefined;
    if (
      parsed.data.feedback !== undefined ||
      parsed.data.rubricBreakdown !== undefined
    ) {
      const existing = await getSubmissionById(id);
      if (!existing || existing.deletedAt) return notFound("提交不存在");
      const subDetail =
        existing.simulationSubmission ??
        existing.quizSubmission ??
        existing.subjectiveSubmission ??
        null;
      const prior = (subDetail?.evaluation as Record<string, unknown> | null) ?? {};
      mergedEvaluation = {
        ...prior,
        totalScore: parsed.data.score,
        maxScore: parsed.data.maxScore,
        ...(parsed.data.feedback !== undefined && { feedback: parsed.data.feedback }),
        ...(parsed.data.rubricBreakdown !== undefined && {
          rubricBreakdown: parsed.data.rubricBreakdown,
        }),
      };
    }

    // 老师手动评分即完成复核（清掉「对话记录对不上」等需复核标记）
    const updated = await updateSubmissionGrade(id, {
      status: "graded",
      score: parsed.data.score,
      maxScore: parsed.data.maxScore,
      clearReview: true,
      // 批改界面带上它看到的状态：AI 正在批改或状态刚变就不写（只防在途重复处理，评分口径和权限不变）
      ...(parsed.data.expectedStatus !== undefined && { expectedStatus: parsed.data.expectedStatus }),
      ...(mergedEvaluation !== undefined && { evaluation: mergedEvaluation }),
    });
    await logAuditEvent({
      action: "submission.grade",
      actorRole: user.role === "admin" ? "admin" : "owner",
      actorId: user.id,
      targetId: id,
      targetType: "submission",
      metadata: {
        score: parsed.data.score,
        maxScore: parsed.data.maxScore,
        hasFeedback: parsed.data.feedback !== undefined,
        hasRubricBreakdown: parsed.data.rubricBreakdown !== undefined,
      },
    });
    return success(updated);
  } catch (err) {
    return handleServiceError(err);
  }
}
