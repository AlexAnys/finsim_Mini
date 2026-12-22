import { NextRequest } from "next/server";
import { getSession } from "@/lib/auth/guards";
import { success, error, validationError, handleServiceError } from "@/lib/api-utils";
import { getFeatureReview } from "@/lib/services/feature-trouble.service";
import { usageDaysSchema } from "@/lib/validators/usage.schema";

/**
 * GET /api/cron/usage-report?days=14 —— 给服务器上的脚本（scripts/ops/usage-report.py）取功能使用汇总，
 * 供两周一次的功能评审。只有人数和次数，不含姓名和账号。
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
    const days = usageDaysSchema.safeParse(request.nextUrl.searchParams.get("days") ?? undefined);
    if (!days.success) return validationError("天数需在 1 到 180 之间");
    return success(await getFeatureReview({ days: days.data }));
  } catch (err) {
    return handleServiceError(err);
  }
}
