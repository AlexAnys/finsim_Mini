import { prisma } from "@/lib/db/prisma";
import { courseClassFilter, teacherCourseFilter } from "@/lib/services/course.service";
import { clampTake } from "@/lib/pagination";
import type { Prisma } from "@prisma/client";

export async function createAnnouncement(data: {
  courseId: string;
  title: string;
  body: string;
  status?: "published" | "draft";
  createdBy: string;
  role?: string;
}) {
  // 验证教师拥有该课程（含协作教师）；管理员可以给任何课程发
  const course = await prisma.course.findUnique({ where: { id: data.courseId } });
  if (!course) throw new Error("FORBIDDEN");
  if (data.role !== "admin" && course.createdBy !== data.createdBy) {
    const collab = await prisma.courseTeacher.findUnique({
      where: { courseId_teacherId: { courseId: data.courseId, teacherId: data.createdBy } },
    });
    if (!collab) throw new Error("FORBIDDEN");
  }

  return prisma.announcement.create({
    data: {
      courseId: data.courseId,
      title: data.title,
      body: data.body,
      status: data.status ?? "draft",
      createdBy: data.createdBy,
    },
  });
}

export async function getAnnouncements(filters: {
  courseId?: string;
  classId?: string;
  teacherId?: string;
  status?: string;
  take?: number;
}) {
  const where: Prisma.AnnouncementWhereInput = {};
  if (filters.courseId) where.courseId = filters.courseId;
  // 老师删掉的（archived）谁都不再看到
  where.status = filters.status ? (filters.status as "published" | "draft") : { not: "archived" };

  // classId / teacherId 同样落到 course 子条件下，显式合并避免 spread 同名 key 覆盖。
  const courseConditions: Prisma.CourseWhereInput[] = [];
  if (filters.classId) courseConditions.push(courseClassFilter(filters.classId));
  if (filters.teacherId) courseConditions.push(teacherCourseFilter(filters.teacherId));
  if (courseConditions.length === 1) {
    where.course = courseConditions[0];
  } else if (courseConditions.length > 1) {
    where.course = { AND: courseConditions };
  }

  return prisma.announcement.findMany({
    where,
    include: {
      course: { select: { courseTitle: true } },
      creator: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: clampTake(filters.take, 100, 200),
  });
}

/** 还在用的公告；删掉的当作不存在 */
export async function getActiveAnnouncement(id: string) {
  const announcement = await prisma.announcement.findFirst({
    where: { id, status: { not: "archived" } },
    select: { courseId: true, title: true },
  });
  if (!announcement) throw new Error("ANNOUNCEMENT_NOT_FOUND");
  return announcement;
}

/** 删除 = 收起来：学生和老师都不再看到，内容留在库里，删错了还找得回 */
export async function deleteAnnouncement(id: string) {
  const { count } = await prisma.announcement.updateMany({
    where: { id, status: { not: "archived" } },
    data: { status: "archived" },
  });
  if (count === 0) throw new Error("ANNOUNCEMENT_NOT_FOUND"); // 两个人同时删，后一个会走到这里
}
