import { studentTaskView } from "@/lib/utils/student-task-view";
import { NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { createTaskInstance, getTaskInstances } from "@/lib/services/task-instance.service";
import { assertKnowledgeSourceScope } from "@/lib/services/course-knowledge-source.service";
import { createTaskInstanceSchema } from "@/lib/validators/task.schema";
import {
  assertTaskInstanceWritable,
  assertTaskReadable,
} from "@/lib/auth/resource-access";
import { assertCourseAccessForStudent, assertCourseAccess, assertCourseNotArchived } from "@/lib/auth/course-access";
import { prisma } from "@/lib/db/prisma";
import { parseListTake } from "@/lib/pagination";
import { success, created, validationError, handleServiceError } from "@/lib/api-utils";

export async function POST(request: NextRequest) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const body = await request.json();
    const parsed = createTaskInstanceSchema.safeParse(body);
    if (!parsed.success) {
      return validationError("请求参数错误", parsed.error.flatten());
    }

    const { user } = result.session;
    const data = parsed.data;

    // PR-FIX-1 A1: 防教师反向读他人 task / 写他人 course / 跨班挂载
    await assertTaskReadable(data.taskId, {
      id: user.id,
      role: user.role,
      classId: user.classId,
    });
    if (data.fromInstanceId) await assertTaskInstanceWritable(data.fromInstanceId, user);
    await assertCourseAccess(data.courseId, user.id, user.role);
    // F4：向已归档课程新建实例应被拒（先恢复）
    await assertCourseNotArchived(data.courseId);
    // 验证 classId 属于该课程（主班或 CourseClass），章节也是这门课的
    const cls = await prisma.course.findUnique({
      where: { id: data.courseId },
      select: {
        classId: true,
        classes: { select: { classId: true } },
      },
    });
    if (!cls) throw new Error("COURSE_NOT_FOUND");
    const ok =
      cls.classId === data.classId ||
      cls.classes.some((cc) => cc.classId === data.classId);
    if (!ok) throw new Error("CLASS_COURSE_MISMATCH");
    await assertKnowledgeSourceScope({ courseId: data.courseId, chapterId: data.chapterId, sectionId: data.sectionId });

    const instance = await createTaskInstance(user.id, data);
    return created(instance);
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}

export async function GET(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;

  const { searchParams } = new URL(request.url);
  const courseId = searchParams.get("courseId") || undefined;
  const classId = searchParams.get("classId") || undefined;
  const status = searchParams.get("status") || undefined;

  try {
    const filters: Record<string, string | number | undefined> = {
      courseId,
      classId,
      status,
      take: parseListTake(searchParams, 100, 200),
    };
    const { user } = result.session;
    if (user.role === "student") {
      if (!user.classId) throw new Error("FORBIDDEN");
      if (courseId) await assertCourseAccessForStudent(courseId, user.classId);
      filters.classId = user.classId;
      filters.status = "published";
    } else if (user.role === "teacher") {
      filters.createdBy = user.id;
    }

    let instances = await getTaskInstances(filters);
    if (user.role === "student" && instances.some((instance) => instance.groupIds.length > 0)) {
      instances = await getTaskInstances({ ...filters, studentId: user.id });
    }
    return success(user.role === "student" ? studentTaskView(instances) : instances);
  } catch (err) {
    return handleServiceError(err, { user: result.session.user });
  }
}
