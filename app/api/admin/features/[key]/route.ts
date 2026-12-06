import { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/guards";
import { success, validationError, notFound, handleServiceError } from "@/lib/api-utils";
import { updateFeatureFlag } from "@/lib/services/feature-flag.service";

const patchSchema = z
  .object({
    rollout: z.enum(["off", "users", "all"]).optional(),
    paused: z.boolean().optional(),
  })
  .refine((v) => v.rollout !== undefined || v.paused !== undefined, "至少修改一项");

/**
 * PATCH /api/admin/features/[key] —— 改开放范围（off / users / all）或紧急停用。仅管理员。
 * 立即生效，不需要重新部署；每次修改写审计日志。
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    const { key } = await params;
    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("参数不合法", parsed.error.flatten());
    return success(await updateFeatureFlag(key, parsed.data, result.session.user.id));
  } catch (err) {
    if (err instanceof Error && err.message === "FEATURE_NOT_FOUND") return notFound("没有这个试做功能");
    return handleServiceError(err);
  }
}
