import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { remindMissingStudents } from "@/lib/services/notification.service";
import { success, handleServiceError } from "@/lib/api-utils";

// 催交：给还没交的学生发站内通知（体检 1-2）
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    return success(await remindMissingStudents(id, { id: user.id, role: user.role }));
  } catch (err) {
    return handleServiceError(err);
  }
}
