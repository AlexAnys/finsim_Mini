import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/guards";
import { markNotificationsRead } from "@/lib/services/notification.service";
import { success, validationError, handleServiceError } from "@/lib/api-utils";

const schema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100).optional() });

// 标为已读：不带 ids 就是全部（只会改到自己的通知）
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;

  try {
    const parsed = schema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return validationError("请求参数错误", parsed.error.flatten());
    return success(await markNotificationsRead(result.session.user.id, parsed.data.ids));
  } catch (err) {
    return handleServiceError(err);
  }
}
