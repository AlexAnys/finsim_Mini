import { withStudentBlocks } from "@/lib/utils/student-block-data";
import { studentTaskView } from "@/lib/utils/student-task-view";
import { NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertCourseAccess, assertCourseReadable } from "@/lib/auth/course-access";
import { archiveCourse, getCourseWithStructure } from "@/lib/services/course.service";
import { logAuditEvent } from "@/lib/services/audit.service";
import { getCourseActorRole } from "@/lib/auth/actor-role";
import { success, notFound, validationError, handleServiceError } from "@/lib/api-utils";
import { prisma } from "@/lib/db/prisma";
import { z } from "zod";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireAuth();
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    await assertCourseReadable(id, {
      id: user.id,
      role: user.role,
      classId: user.classId,
    });
    const course = await getCourseWithStructure(id, user);
    if (!course) return notFound("课程不存在");
    return success(user.role === "student" ? studentTaskView(withStudentBlocks(course)) : course);
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}

const patchSchema = z.object({
  semesterStartDate: z.string().datetime().optional(),
  courseTitle: z.string().min(1).optional(),
  description: z.string().optional(),
}).refine(data => Object.keys(data).length > 0, { message: "至少提供一个字段" });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    await assertCourseAccess(id, result.session.user.id, result.session.user.role);

    const body = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return validationError("请求参数错误", parsed.error.flatten());
    }

    const updateData: Record<string, unknown> = {};
    if (parsed.data.semesterStartDate) {
      updateData.semesterStartDate = new Date(parsed.data.semesterStartDate);
    }
    if (parsed.data.courseTitle) updateData.courseTitle = parsed.data.courseTitle;
    if (parsed.data.description !== undefined) updateData.description = parsed.data.description;

    // Unit 5c: actor role for audit
    const actorRole = await getCourseActorRole(
      id,
      result.session.user.id,
      result.session.user.role,
    );
    const updated = await prisma.course.update({ where: { id }, data: updateData });
    // PR-FIX-1 UX5: 安全敏感写入强制 audit（不依赖 ENABLE_AUDIT_LOGS）
    await logAuditEvent({
      action: "course.update",
      actorRole,
      actorId: result.session.user.id,
      targetId: id,
      targetType: "course",
      metadata: { fields: Object.keys(updateData)},
    });
    return success(updated);
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}

// 课程归档（软删除）：DELETE 语义已从硬删改为归档（移入回收站，可恢复）。
// 业务逻辑（owner/admin 守卫 + audit）在 archiveCourse Service，本处仅薄包装。
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    await archiveCourse(id, result.session.user.id, result.session.user.role);
    return success({ archived: true });
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}
