import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { assertTaskQuestionsWritable } from "@/lib/auth/resource-access";
import { createImportJob } from "@/lib/services/import-job.service";
import { assertTaskNotPublished } from "@/lib/services/task.service";
import { getStorage, validateFile } from "@/lib/services/storage.service";
import { created, validationError, validationErrorWithCode, handleServiceError } from "@/lib/api-utils";

export async function POST(request: NextRequest) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const taskId = formData.get("taskId");

    if (!file) {
      return validationError("请选择要上传的文件");
    }
    if (typeof taskId !== "string" || !taskId) {
      return validationError("缺少 taskId");
    }

    const validation = validateFile(file.type, file.size, ["document"]);
    if (!validation.valid) {
      return validation.code
        ? validationErrorWithCode(validation.code, validation.error!)
        : validationError(validation.error!);
    }

    // 先确认是自己的测验，再存文件、建导入任务：导入的题目会直接写进这个任务
    const { user } = result.session;
    await assertTaskQuestionsWritable(taskId, { id: user.id, role: user.role });
    await assertTaskNotPublished(taskId);

    const buffer = Buffer.from(await file.arrayBuffer());
    const storage = getStorage();
    const { filePath } = await storage.save(buffer, file.name, file.type);

    const job = await createImportJob({
      teacherId: user.id,
      taskId,
      fileName: file.name,
      filePath,
    });

    return created(job);
  } catch (err) {
    return handleServiceError(err);
  }
}
