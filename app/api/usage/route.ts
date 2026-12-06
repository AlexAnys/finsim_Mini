import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/guards";
import { success, error, validationError, handleServiceError } from "@/lib/api-utils";
import { recordClientUsage } from "@/lib/services/usage-client.service";

const bodySchema = z.object({
  feature: z.string().min(1).max(80),
  action: z.string().min(1).max(80),
  targetType: z.string().max(50).optional(),
  targetId: z.string().max(120).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/**
 * POST /api/usage —— 浏览器上报一次功能使用。
 * 检查规则见 lib/services/usage-client.service.ts；用户和角色取自登录态，不信任请求体。
 */
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("使用记录参数不合法", parsed.error.flatten());
    const outcome = await recordClientUsage({
      ...parsed.data,
      userId: result.session.user.id,
      role: result.session.user.role,
    });
    if (!outcome.recorded && outcome.reason === "ACTION_NOT_ALLOWED") {
      return validationError("这个动作不能由浏览器上报");
    }
    if (!outcome.recorded && outcome.reason === "RATE_LIMITED") {
      return error("RATE_LIMITED", "上报太频繁，请稍后再试", 429);
    }
    return success(outcome);
  } catch (err) {
    return handleServiceError(err);
  }
}
