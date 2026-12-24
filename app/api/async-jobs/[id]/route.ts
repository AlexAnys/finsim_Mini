import { requireAuth } from "@/lib/auth/guards";
import { handleServiceError, success } from "@/lib/api-utils";
import { getAsyncJob } from "@/lib/services/async-job.service";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAuth();
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const job = await getAsyncJob(id, result.session.user);
    // 批到哪一步、批没批成是后台的事，公布前不告诉学生（负责人 2026-12-18）
    if (result.session.user.role === "student" && job.type === "submission_grade") throw new Error("FORBIDDEN");
    return success(job);
  } catch (err) {
    return handleServiceError(err);
  }
}
