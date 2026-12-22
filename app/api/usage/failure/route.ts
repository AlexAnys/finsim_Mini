import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/guards";
import { success, validationError, handleServiceError } from "@/lib/api-utils";
import { recordClientFailure } from "@/lib/services/client-failure.service";
import { BROWSER_ERRORS } from "@/lib/usage/browser-errors";

const bodySchema = z
  .object({
    path: z.string().min(1).max(300).startsWith("/"),
    kind: z.enum(["page", "script"]),
    code: z.enum(BROWSER_ERRORS),
  })
  .strict();

/**
 * POST /api/usage/failure —— 页面在浏览器里崩掉，或点了按钮程序出错。
 * 只收哪个页面、错误类型（TypeError 这种名字）；报错原文和页面内容不收也不存。
 */
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError("失败记录参数不合法");
    const { id, role } = result.session.user;
    return success({ recorded: await recordClientFailure({ ...parsed.data, userId: id, role }) });
  } catch (err) {
    return handleServiceError(err);
  }
}
