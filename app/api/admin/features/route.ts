import { requireRole } from "@/lib/auth/guards";
import { success, handleServiceError } from "@/lib/api-utils";
import { listFeaturesForAdmin } from "@/lib/services/feature-flag.service";

/** GET /api/admin/features —— 所有试做功能的开放范围、名单和近 30 天使用情况。仅管理员。 */
export async function GET() {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    return success({ features: await listFeaturesForAdmin() });
  } catch (err) {
    return handleServiceError(err);
  }
}
