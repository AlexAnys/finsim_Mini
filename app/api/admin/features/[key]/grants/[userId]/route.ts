import { requireRole } from "@/lib/auth/guards";
import { success, notFound, handleServiceError } from "@/lib/api-utils";
import { revokeFeatureGrant } from "@/lib/services/feature-flag.service";

/** DELETE /api/admin/features/[key]/grants/[userId] —— 从名单里移除某个人（收回）。仅管理员。 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ key: string; userId: string }> },
) {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    const { key, userId } = await params;
    await revokeFeatureGrant(key, userId, result.session.user.id);
    return success({ key, userId });
  } catch (err) {
    if (err instanceof Error && err.message === "FEATURE_NOT_FOUND") return notFound("没有这个试做功能");
    if (err instanceof Error && err.message === "GRANT_NOT_FOUND") return notFound("名单里没有这个人");
    return handleServiceError(err);
  }
}
