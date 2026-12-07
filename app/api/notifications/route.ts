import { requireAuth } from "@/lib/auth/guards";
import { listNotifications } from "@/lib/services/notification.service";
import { success, handleServiceError } from "@/lib/api-utils";

// 顶栏铃铛：自己最近 20 条通知和未读数
export async function GET() {
  const result = await requireAuth();
  if (result.error) return result.error;

  try {
    return success(await listNotifications(result.session.user.id));
  } catch (err) {
    return handleServiceError(err);
  }
}
