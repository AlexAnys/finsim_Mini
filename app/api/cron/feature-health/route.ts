import { NextRequest } from "next/server";
import { getSession } from "@/lib/auth/guards";
import { success, error, handleServiceError } from "@/lib/api-utils";
import { getFeatureHealth } from "@/lib/services/feature-health.service";

/**
 * GET /api/cron/feature-health —— 核心功能最近 24 小时有没有连续失败，给服务器上的 scripts/ops/feature-health.py 取。
 * 只读；只有功能名、次数、时间和报错类别，不含姓名、账号、id 和报错原文。
 * 鉴权同其他 cron 接口：x-cron-token 等于 CRON_TOKEN，或管理员登录。
 */
export async function GET(request: NextRequest) {
  const cronToken = process.env.CRON_TOKEN;
  const authorized = !!cronToken && request.headers.get("x-cron-token") === cronToken;
  if (!authorized) {
    const session = await getSession();
    if (!session?.user || session.user.role !== "admin") {
      return error("UNAUTHORIZED", "需要 cron token 或 admin 角色", 401);
    }
  }
  try {
    return success(await getFeatureHealth());
  } catch (err) {
    return handleServiceError(err);
  }
}
