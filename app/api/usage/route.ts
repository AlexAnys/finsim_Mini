import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/guards";
import { success, validationError, handleServiceError } from "@/lib/api-utils";
import { isAllowedAction } from "@/lib/features/registry";
import { recordUsage } from "@/lib/services/usage.service";

const bodySchema = z.object({
  feature: z.string().min(1).max(80),
  action: z.string().min(1).max(80),
  targetType: z.string().max(50).optional(),
  targetId: z.string().max(120).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/**
 * POST /api/usage —— 浏览器上报一次功能使用。
 * 只接受 registry 里登记为 clientActions 的动作；用户和角色取自登录态，不信任请求体。
 */
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("使用记录参数不合法", parsed.error.flatten());
    const { feature, action, targetType, targetId, metadata } = parsed.data;
    if (!isAllowedAction(feature, action, "client")) {
      return validationError("这个动作不能由浏览器上报");
    }
    const recorded = await recordUsage({
      feature,
      action,
      targetType,
      targetId,
      metadata,
      userId: result.session.user.id,
      role: result.session.user.role,
      source: "client",
    });
    return success({ recorded });
  } catch (err) {
    return handleServiceError(err);
  }
}
