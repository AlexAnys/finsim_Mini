import { studentTaskView } from "@/lib/utils/student-task-view";
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { assertTaskInstanceReadable } from "@/lib/auth/resource-access";
import { updateTaskInstance, deleteTaskInstance, getOwnHandIns, getTaskInstanceById } from "@/lib/services/task-instance.service";
import { updateTaskInstanceSchema } from "@/lib/validators/task.schema";
import { success, notFound, validationError, handleServiceError } from "@/lib/api-utils";
import { withFrozenTask } from "@/lib/services/task-version";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin", "student"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    await assertTaskInstanceReadable(
      id,
      {
        id: user.id,
        role: user.role,
        classId: user.classId,
      },
      // Unit 3: 学生回看自己 closed 任务的题目/对话只读详情
      { allowClosedWithOwnSubmission: user.role === "student" },
    );
    const live = await getTaskInstanceById(id);
    // 学生拿到的 task 是发布时冻结的那一版；老师、管理员照旧看现行模板
    const instance = live && user.role === "student" ? withFrozenTask(live) : live;
    if (!instance) return notFound("任务不存在");
    if (user.role !== "student") return success(instance);
    return success({ ...studentTaskView(instance), handIns: await getOwnHandIns(id, user.id) });
  } catch (err) {
    console.error("[task-instance GET] Error:", err);
    return handleServiceError(err, { user: result.session.user });
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const body = await request.json();
    const parsed = updateTaskInstanceSchema.safeParse(body);
    if (!parsed.success) {
      return validationError("请求参数错误", parsed.error.flatten());
    }

    const { user } = result.session;
    const instance = await updateTaskInstance(id, user.id, parsed.data, user.role);
    return success(instance);
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    await deleteTaskInstance(id, user.id, user.role);
    return success({ deleted: true });
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}
