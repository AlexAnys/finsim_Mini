import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { success, validationError, handleServiceError } from "@/lib/api-utils";
import { getFeatureReview } from "@/lib/services/feature-trouble.service";
import { usageDaysSchema } from "@/lib/validators/usage.schema";

/** GET /api/admin/usage?days=14 —— 每个功能的使用人数、次数、AI 调用和反馈（不含姓名）。仅管理员。 */
export async function GET(request: NextRequest) {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    const days = usageDaysSchema.safeParse(request.nextUrl.searchParams.get("days") ?? undefined);
    if (!days.success) return validationError("天数需在 1 到 180 之间");
    return success(await getFeatureReview({ days: days.data }));
  } catch (err) {
    return handleServiceError(err);
  }
}
