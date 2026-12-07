import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/guards";
import { success, error, validationError, handleServiceError } from "@/lib/api-utils";
import { trackUsage } from "@/lib/services/usage-tracking.service";

const bodySchema = z.union([
  z.object({ path: z.string().min(1).max(300).startsWith("/") }).strict(),
  z
    .object({
      feature: z.string().min(1).max(80),
      action: z.string().min(1).max(40).optional(),
    })
    .strict(),
]);

/**
 * POST /api/usage/track —— 功能目录的自动使用记录：页面打开（path）或页面里的功能/按钮（feature + action）。
 * 只记谁、何时、哪个功能；地址只用来认出功能，不保存。规则见 lib/services/usage-tracking.service.ts。
 */
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("使用记录参数不合法", parsed.error.flatten());
    const outcome = await trackUsage({
      ...parsed.data,
      userId: result.session.user.id,
      role: result.session.user.role,
    });
    if (!outcome.recorded && outcome.reason === "RATE_LIMITED") {
      return error("RATE_LIMITED", "上报太频繁，请稍后再试", 429);
    }
    return success(outcome);
  } catch (err) {
    return handleServiceError(err);
  }
}
