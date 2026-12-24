import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { assertCourseAccess, assertCourseNotArchived } from "@/lib/auth/course-access";
import { getCourseActorRole } from "@/lib/auth/actor-role";
import { deleteAnnouncement, getActiveAnnouncement } from "@/lib/services/announcement.service";
import { logAuditEvent } from "@/lib/services/audit.service";
import { success, handleServiceError } from "@/lib/api-utils";

/** 删除公告：课程的负责人、协作老师和管理员可以删 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  const { user } = result.session;
  try {
    const { id } = await params;
    const { courseId, title } = await getActiveAnnouncement(id);
    await assertCourseAccess(courseId, user.id, user.role);
    await assertCourseNotArchived(courseId);
    const actorRole = await getCourseActorRole(courseId, user.id, user.role);
    await deleteAnnouncement(id);
    await logAuditEvent({
      action: "announcement.delete",
      actorRole,
      actorId: user.id,
      targetId: id,
      targetType: "Announcement",
      metadata: { courseId, title },
    });
    return success({ id });
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}
