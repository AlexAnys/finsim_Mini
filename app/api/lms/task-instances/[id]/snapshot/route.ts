import { taskProblem } from "@/lib/utils/task-problem";
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { updateTaskInstanceSnapshot } from "@/lib/services/task-instance.service";
import { updateTaskInstanceSnapshotSchema } from "@/lib/validators/task.schema";
import { success, validationError, handleServiceError } from "@/lib/api-utils";

// 老师在任务页改这个班正在用的那一份（学生看到的内容），不动别的班，也不动已经交了的
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const body = await request.json();
    const parsed = updateTaskInstanceSnapshotSchema.safeParse(body);
    if (!parsed.success) {
      return validationError(taskProblem(parsed.error), parsed.error.flatten());
    }
    const { user } = result.session;
    const data = await updateTaskInstanceSnapshot(id, user.id, parsed.data, user.role);
    return success(data);
  } catch (err) {
    return handleServiceError(err);
  }
}
