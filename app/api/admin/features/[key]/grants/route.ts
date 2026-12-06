import { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/guards";
import { success, validationError, notFound, handleServiceError } from "@/lib/api-utils";
import { grantFeatureByEmail } from "@/lib/services/feature-flag.service";

const bodySchema = z.object({
  email: z.string().trim().email("邮箱格式不对").max(200),
  note: z.string().trim().max(200).optional(),
});

/** POST /api/admin/features/[key]/grants —— 按邮箱把试做功能开放给某个人。仅管理员。 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const result = await requireRole(["admin"]);
  if (result.error) return result.error;
  try {
    const { key } = await params;
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("参数不合法", parsed.error.flatten());
    const user = await grantFeatureByEmail(key, parsed.data.email, result.session.user.id, parsed.data.note);
    return success({ userId: user.id, name: user.name, email: user.email, rollout: user.rollout });
  } catch (err) {
    if (err instanceof Error && err.message === "FEATURE_NOT_FOUND") return notFound("没有这个试做功能");
    if (err instanceof Error && err.message === "USER_NOT_FOUND") return notFound("没有找到这个邮箱的账号");
    return handleServiceError(err);
  }
}
