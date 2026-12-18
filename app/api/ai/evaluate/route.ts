import { loadInstanceGradingTask } from "@/lib/services/task-version";
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { evaluateSimulation } from "@/lib/services/ai.service";
import { success, validationError, handleServiceError } from "@/lib/api-utils";
import { assetAllocationSchema } from "@/lib/validators/submission.schema";
import { prisma } from "@/lib/db/prisma";
import { assertTaskInstanceReadable, assertTaskReadable } from "@/lib/auth/resource-access";
import { z } from "zod";
import { readPlan, TEACHING_FEATURE } from "@/lib/learning/plan";
import { isFeaturePaused } from "@/lib/services/feature-flag.service";

const evaluateSchema = z.object({
  taskId: z.string().uuid().optional(),
  taskInstanceId: z.string().uuid().optional(),
  taskName: z.string(),
  requirements: z.string().optional(),
  scenario: z.string(),
  evaluatorPersona: z.string().optional(),
  strictnessLevel: z.string().default("MODERATE"),
  transcript: z.array(z.object({ role: z.string(), text: z.string() })),
  rubric: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    maxPoints: z.number(),
  })),
  // PR-FIX-2 B4: 复用 assetAllocationSchema（含 snapshots），原 inline schema 缺 snapshots 导致 zod strip
  assets: assetAllocationSchema.optional(),
});

// 学生正常评分流程走 /api/submissions（异步队列），从不直接打 evaluate。
// /sim/<id>?preview=true 链接全部从教师 dashboard 出来（teacher/instances/[id]/page.tsx
// 与 attention-list / task-card），没有任何学生入口。给学生开放 evaluate 等于
// 让学生用 DevTools 改 rubric / scenario 反复试取分上限 + 烧 AI 配额。
export async function POST(request: NextRequest) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const body = await request.json();
    const parsed = evaluateSchema.safeParse(body);
    if (!parsed.success) {
      return validationError("请求参数错误", parsed.error.flatten());
    }

    const settingsUserId = await resolveSettingsUserId({
      user: result.session.user,
      taskId: parsed.data.taskId,
      taskInstanceId: parsed.data.taskInstanceId,
    });
    const frozenTask = parsed.data.taskInstanceId ? await loadInstanceGradingTask(parsed.data.taskInstanceId) : null;
    // 老师预览时也按任务实际的评分方式评：打开了新教学模式就走逐点证据评分
    const plan = frozenTask?.simulationConfig ? readPlan(frozenTask.simulationConfig.teachingPlan) : null;
    const teaching = plan && !(await isFeaturePaused(TEACHING_FEATURE)) ? { plan } : undefined;
    const input = frozenTask?.simulationConfig ? { ...parsed.data, teaching, taskName: frozenTask.taskName, requirements: frozenTask.requirements ?? undefined,
      scenario: frozenTask.simulationConfig.scenario, evaluatorPersona: frozenTask.simulationConfig.evaluatorPersona ?? undefined,
      strictnessLevel: frozenTask.simulationConfig.strictnessLevel, rubric: frozenTask.scoringCriteria.map(c => ({ id: c.id, name: c.name, description: c.description ?? undefined, maxPoints: c.maxPoints })) } : parsed.data;
    const evaluation = await evaluateSimulation(result.session.user.id, input, {
      settingsUserId,
      metadata: {
        taskId: parsed.data.taskId,
        taskInstanceId: parsed.data.taskInstanceId,
        settingsSource: settingsUserId === result.session.user.id ? "actor" : "teacher",
      },
    });
    return success(evaluation);
  } catch (err) {
    return handleServiceError(err);
  }
}

async function resolveSettingsUserId(input: {
  user: { id: string; role: string; classId?: string | null };
  taskId?: string;
  taskInstanceId?: string;
}) {
  if (input.taskInstanceId) {
    await assertTaskInstanceReadable(input.taskInstanceId, input.user);
    const instance = await prisma.taskInstance.findUnique({
      where: { id: input.taskInstanceId },
      select: { taskId: true, createdBy: true },
    });
    if (!instance) throw new Error("INSTANCE_NOT_FOUND");
    if (input.taskId && instance.taskId !== input.taskId) throw new Error("FORBIDDEN");
    return instance.createdBy || input.user.id;
  }

  if (input.taskId) {
    await assertTaskReadable(input.taskId, input.user);
    const task = await prisma.task.findUnique({
      where: { id: input.taskId },
      select: { creatorId: true },
    });
    return task?.creatorId || input.user.id;
  }

  return input.user.id;
}
