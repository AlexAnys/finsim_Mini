import { requireRole } from "@/lib/auth/guards";
import { getUnreleasedGrades } from "@/lib/services/dashboard.service";
import { success, handleServiceError } from "@/lib/api-utils";

// 体检 D7：仪表盘「需审核」里的待公布成绩（老师自己能管的提交）
export async function GET() {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    return success(await getUnreleasedGrades(result.session.user.id));
  } catch (err) {
    return handleServiceError(err);
  }
}
