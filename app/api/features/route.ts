import { requireAuth } from "@/lib/auth/guards";
import { success, handleServiceError } from "@/lib/api-utils";
import { listEnabledFeatures, listPausedFeatures } from "@/lib/services/feature-flag.service";

/**
 * GET /api/features —— 当前登录用户能看到的试做功能 key 列表，以及正被紧急停用的功能。
 * 前端用 useFeature(key) / useFeaturePaused(key) 读取；没打开的功能不显示入口。
 */
export async function GET() {
  const result = await requireAuth();
  if (result.error) return result.error;
  try {
    const [enabled, paused] = await Promise.all([listEnabledFeatures(result.session.user.id), listPausedFeatures()]);
    return success({ enabled, paused });
  } catch (err) {
    return handleServiceError(err);
  }
}
