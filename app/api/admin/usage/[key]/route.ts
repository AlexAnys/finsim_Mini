import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { success, error, validationError, handleServiceError } from "@/lib/api-utils";
import { getCatalogFeature } from "@/lib/features/catalog";
import { summarizeUsage } from "@/lib/services/usage.service";
import { usageDaysSchema } from "@/lib/validators/usage.schema";

/** GET /api/admin/usage/[key]?days=14 —— 这个功能是谁用的：姓名、角色、次数、最近一次。仅管理员。 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    const { key } = await params;
    if (!getCatalogFeature(key)) return error("FEATURE_NOT_FOUND", "功能目录里没有这个功能", 404);
    const days = usageDaysSchema.safeParse(request.nextUrl.searchParams.get("days") ?? undefined);
    if (!days.success) return validationError("天数需在 1 到 180 之间");
    const since = new Date(Date.now() - days.data * 24 * 60 * 60 * 1000);
    return success(await summarizeUsage(key, { since }));
  } catch (err) {
    return handleServiceError(err);
  }
}
