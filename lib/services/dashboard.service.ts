import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";
import { courseClassFilter, teacherCourseFilter } from "@/lib/services/course.service";
import { normalizeScore } from "@/lib/services/analytics-v2.service";
import { LOW_SCORE_PERCENT } from "@/lib/utils/teacher-dashboard-transforms";
import { averagePercent } from "@/lib/utils/grades-transforms";

// ============================================
// 教师仪表盘
// ============================================
export async function getTeacherDashboard(teacherId: string) {
  // 本周提交、较上周和 8 周趋势要数全部提交，不能只看最近 10 条（体检 4-3/4-9）。
  // 多取一周，浏览器按本地时区切周时不会漏掉周一凌晨的提交。
  const periodStart = new Date(Date.now() - 9 * 7 * 24 * 3_600_000);
  const [courses, taskInstances, recentSubmissions, periodSubmissions, announcements, scheduleSlots] = await Promise.all([
    // 课程列表
    prisma.course.findMany({
      where: teacherCourseFilter(teacherId),
      include: { class: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    // 任务实例统计（含 standalone 实例，即 courseId=null 的实例）
    prisma.taskInstance.findMany({
      where: {
        OR: [
          // standalone（courseId=null）或非归档课程的、本人创建的实例（归档课程的实例消失）
          { createdBy: teacherId, OR: [{ courseId: null }, { course: { deletedAt: null } }] },
          { course: teacherCourseFilter(teacherId) },
        ],
      },
      include: {
        task: { select: { id: true, taskName: true, taskType: true } },
        class: { select: { id: true, name: true, _count: { select: { students: true } } } },
        course: { select: { id: true, courseTitle: true } },
        chapter: { select: { id: true, title: true } },
        section: { select: { id: true, title: true } },
        _count: { select: { submissions: { where: { deletedAt: null } } } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    // 最近提交
    prisma.submission.findMany({
      where: { deletedAt: null, ...teacherSubmissionScope(teacherId) },
      include: {
        student: { select: { id: true, name: true } },
        task: { select: { id: true, taskName: true } },
      },
      orderBy: { submittedAt: "desc" },
      take: 10,
    }),
    // 近 9 周的全部提交，只取计数和算分需要的字段
    prisma.submission.findMany({
      where: {
        deletedAt: null,
        AND: [teacherSubmissionScope(teacherId), { OR: [{ submittedAt: { gte: periodStart } }, { gradedAt: { gte: periodStart } }] }],
      },
      select: { taskInstanceId: true, status: true, score: true, maxScore: true, submittedAt: true, gradedAt: true },
    }),
    // 最近公告
    prisma.announcement.findMany({
      where: { course: teacherCourseFilter(teacherId) },
      include: { course: { select: { courseTitle: true } } },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    // 课表时段
    prisma.scheduleSlot.findMany({
      where: { course: teacherCourseFilter(teacherId) },
      include: {
        course: {
          select: {
            id: true,
            courseTitle: true,
            semesterStartDate: true,
            class: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ dayOfWeek: "asc" }, { slotIndex: "asc" }],
    }),
  ]);

  // 聚合统计（并行执行）
  const submissionFilter = teacherSubmissionScope(teacherId);
  const [submittedCount, gradedCount, pendingCount, unreleasedCount] = await Promise.all([
    prisma.submission.count({
      where: { deletedAt: null, ...submissionFilter, status: "submitted" },
    }),
    prisma.submission.count({
      where: { deletedAt: null, ...submissionFilter, status: "graded" },
    }),
    prisma.submission.count({
      where: { deletedAt: null, ...submissionFilter, status: { in: ["submitted", "grading"] } },
    }),
    // 体检 D7：已批改、还没公布给学生的（老师主动撤回过的不算，那是有意不公布）
    prisma.submission.count({ where: { ...unreleasedWhere(teacherId) } }),
  ]);

  // 统计过期未提交
  const publishedInstances = taskInstances.filter((ti) => ti.status === "published");
  const draftCount = taskInstances.filter((ti) => ti.status === "draft").length;
  const publishedCount = publishedInstances.length;

  // 实时聚合 analytics（avgScore + submissionCount）。扫这批 instance 的 graded
  // submissions，按 instanceId 分组算归一化均分（0-100）。
  const instanceIds = taskInstances.map((ti) => ti.id);
  const [liveAnalytics, submittedStudents] = await Promise.all([
    computeLiveAnalytics(instanceIds),
    countSubmittedStudents(instanceIds),
  ]);
  const taskInstancesWithAnalytics = taskInstances.map((ti) => ({
    ...ti,
    analytics: liveAnalytics.get(ti.id) ?? null,
    submittedStudentCount: submittedStudents.get(ti.id) ?? 0,
  }));

  return {
    courses,
    taskInstances: taskInstancesWithAnalytics,
    recentSubmissions,
    periodSubmissions,
    announcements,
    scheduleSlots,
    stats: {
      submittedCount,
      gradedCount,
      pendingCount,
      unreleasedCount,
      draftCount,
      publishedCount,
    },
  };
}

// 范围与「能公布」的权限一致（assertTaskInstanceWritable：自己发布的任务或任教课程里的任务；
// 没有任务实例的看模板创建者），列出来的都能一键公布；已归档课程的不列。
function unreleasedWhere(teacherId: string): Prisma.SubmissionWhereInput {
  return {
    deletedAt: null,
    status: "graded",
    releasedAt: null,
    releaseSuppressedAt: null,
    OR: [
      { taskInstanceId: null, task: { creatorId: teacherId } },
      { taskInstance: { createdBy: teacherId, OR: [{ courseId: null }, { course: { deletedAt: null } }] } },
      { taskInstance: { course: teacherCourseFilter(teacherId) } },
    ],
  };
}

/** 体检 D7：已批改未公布的成绩，按任务分组给仪表盘「需审核」里一键公布（最多 500 份，与批量公布上限一致） */
export async function getUnreleasedGrades(teacherId: string) {
  const [total, rows] = await Promise.all([
    prisma.submission.count({ where: unreleasedWhere(teacherId) }),
    prisma.submission.findMany({
      where: unreleasedWhere(teacherId),
      orderBy: { gradedAt: "desc" },
      take: 500,
      select: {
        id: true,
        score: true,
        maxScore: true,
        gradedAt: true,
        student: { select: { name: true } },
        task: { select: { taskName: true } },
        taskInstance: { select: { id: true, title: true, class: { select: { name: true } } } },
      },
    }),
  ]);
  const groups = new Map<string, {
    instanceId: string | null;
    title: string;
    className: string | null;
    submissions: Array<{ id: string; studentName: string; score: number | null; maxScore: number | null }>;
  }>();
  for (const r of rows) {
    const key = r.taskInstance?.id ?? `task:${r.task?.taskName ?? ""}`;
    const group = groups.get(key) ?? {
      instanceId: r.taskInstance?.id ?? null,
      title: r.taskInstance?.title ?? r.task?.taskName ?? "任务",
      className: r.taskInstance?.class?.name ?? null,
      submissions: [],
    };
    group.submissions.push({
      id: r.id,
      studentName: r.student?.name ?? "学生",
      score: r.score == null ? null : Number(r.score),
      maxScore: r.maxScore == null ? null : Number(r.maxScore),
    });
    groups.set(key, group);
  }
  return { total, listed: rows.length, groups: Array.from(groups.values()) };
}

// 老师能看到的提交：本人任务的（排除已归档课程里的实例），或本人任教课程里的。
function teacherSubmissionScope(teacherId: string) {
  return {
    OR: [
      {
        task: { creatorId: teacherId },
        OR: [
          { taskInstanceId: null },
          { taskInstance: { OR: [{ courseId: null }, { course: { deletedAt: null } }] } },
        ],
      },
      { taskInstance: { course: teacherCourseFilter(teacherId) } },
    ],
  };
}

// ============================================
// Live analytics 聚合
// ============================================
export interface LiveInstanceAnalytics {
  /** 百分制均分（逐份 得分÷满分×100 再平均） */
  avgScore: number | null;
  /** 原始分均分和满分：所有已批改份数满分相同时才有（体检 D6：单个任务写「原始分/满分」） */
  avgRaw: number | null;
  maxScore: number | null;
  submissionCount: number;
  /** 最近一次批改得分率低于 60% 的学生人数（体检 4-4：不再用均分估算） */
  lowScoreStudentCount: number;
}

/**
 * 按 taskInstanceId 分组，计算 graded submission 的归一化均分（0-100）+ 已批改数，
 * 以及每个学生最近一次批改的得分率低于 60% 的人数。
 * 与 insights.service.ts / analytics-v2.service.ts 的 normalizeScore 同口径：
 *   (score / maxScore) * 100，逐条算后取平均。
 */
async function computeLiveAnalytics(
  instanceIds: string[],
): Promise<Map<string, LiveInstanceAnalytics>> {
  const result = new Map<string, LiveInstanceAnalytics>();
  if (instanceIds.length === 0) return result;

  const graded = await prisma.submission.findMany({
    where: { deletedAt: null,
      taskInstanceId: { in: instanceIds },
      status: "graded",
      score: { not: null },
      maxScore: { not: null },
    },
    select: { taskInstanceId: true, studentId: true, score: true, maxScore: true },
    orderBy: { submittedAt: "asc" },
  });

  const bucket = new Map<string, { scores: number[]; raws: number[]; maxes: Set<number>; latestByStudent: Map<string, number> }>();
  for (const s of graded) {
    if (!s.taskInstanceId) continue;
    const pct = normalizeScore(s.score, s.maxScore);
    if (pct === null) continue;
    const entry = bucket.get(s.taskInstanceId) ?? { scores: [] as number[], raws: [] as number[], maxes: new Set<number>(), latestByStudent: new Map<string, number>() };
    entry.scores.push(pct);
    entry.raws.push(Number(s.score));
    entry.maxes.add(Number(s.maxScore));
    entry.latestByStudent.set(s.studentId, pct); // ascending order: the last one wins
    bucket.set(s.taskInstanceId, entry);
  }
  for (const [id, { scores, raws, maxes, latestByStudent }] of bucket) {
    const sum = scores.reduce((a, b) => a + b, 0);
    const sameMax = maxes.size === 1 ? [...maxes][0] : null;
    result.set(id, {
      avgScore: Math.round((sum / scores.length) * 100) / 100,
      avgRaw: sameMax === null ? null : Math.round((raws.reduce((a, b) => a + b, 0) / raws.length) * 10) / 10,
      maxScore: sameMax,
      submissionCount: scores.length,
      lowScoreStudentCount: [...latestByStudent.values()].filter((pct) => pct < LOW_SCORE_PERCENT).length,
    });
  }
  return result;
}

/** 每个任务有多少名学生交过（同一人交多次算一人；体检 4-8 完成率按人数）。 */
async function countSubmittedStudents(instanceIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (instanceIds.length === 0) return counts;
  const rows = await prisma.submission.findMany({
    where: { deletedAt: null, taskInstanceId: { in: instanceIds } },
    select: { taskInstanceId: true, studentId: true },
    distinct: ["taskInstanceId", "studentId"],
  });
  for (const row of rows) {
    if (row.taskInstanceId) counts.set(row.taskInstanceId, (counts.get(row.taskInstanceId) ?? 0) + 1);
  }
  return counts;
}

// ============================================
// 学生仪表盘
// ============================================
export async function getStudentDashboard(studentId: string, classId: string) {
  const [courses, taskInstances, mySubmissions, announcements, scheduleSlots] = await Promise.all([
    // 本班课程（通过 CourseClass 关联）
    prisma.course.findMany({
      where: courseClassFilter(classId),
      include: {
        classes: { include: { class: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: "desc" },
    }),
    // Unit 3: 包含已发布 + 已关闭的本班任务实例。closed 状态稍后过滤为"我有 submission"
    prisma.taskInstance.findMany({
      where: {
        classId,
        status: { in: ["published", "closed"] },
        // 已归档课程的任务对学生消失（保留 standalone courseId=null）
        OR: [{ courseId: null }, { course: { deletedAt: null } }],
      },
      include: {
        task: { select: { id: true, taskName: true, taskType: true } },
        course: { select: { id: true, courseTitle: true } },
        chapter: { select: { id: true, title: true } },
        section: { select: { id: true, title: true } },
      },
      orderBy: { dueAt: "asc" },
    }),
    // 我的提交
    prisma.submission.findMany({
      where: { deletedAt: null, studentId },
      select: {
        id: true,
        taskId: true,
        taskInstanceId: true,
        status: true,
        score: true,
        maxScore: true,
        submittedAt: true,
        gradedAt: true,
        releasedAt: true,
        // 成绩统计按课程分组，并和成绩页一样不算已归档课程
        taskInstance: { select: { courseId: true, course: { select: { deletedAt: true } } } },
      },
      orderBy: { submittedAt: "desc" },
    }),
    // 公告（通过 CourseClass 关联的课程公告）
    prisma.announcement.findMany({
      where: {
        course: courseClassFilter(classId),
        status: "published",
      },
      include: {
        course: { select: { courseTitle: true } },
        creator: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    // 课表（通过 CourseClass 关联的课程课表）
    prisma.scheduleSlot.findMany({
      where: { course: courseClassFilter(classId) },
      include: {
        course: { select: { courseTitle: true, semesterStartDate: true } },
      },
      orderBy: [{ dayOfWeek: "asc" }, { slotIndex: "asc" }],
    }),
  ]);

  // Unit 3: closed 任务实例仅当本人有 submission 时保留（隐私 + 体验，避免列表混入未参与的已结束任务）
  const mySubInstanceIds = new Set(
    mySubmissions
      .map((s) => s.taskInstanceId)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
  const visibleTaskInstances = taskInstances.filter((ti) =>
    ti.status === "published" || (ti.status === "closed" && mySubInstanceIds.has(ti.id)),
  );

  // 为每个任务实例计算学生状态
  const taskWithStatus = visibleTaskInstances.map((ti) => {
    const subs = mySubmissions.filter((s) => s.taskInstanceId === ti.id);
    const latestSub = subs[0];
    const now = new Date();
    const isOverdue = now > ti.dueAt;

    let studentStatus: "todo" | "submitted" | "grading" | "graded" | "failed" | "overdue" = "todo";
    if (latestSub) {
      // 老师公布前，学生看到的一律是「已提交、等待公布」，不能一处写已批改、一处写等待公布（审计 4-7）
      if (latestSub.status === "graded" && latestSub.releasedAt) studentStatus = "graded";
      else if (latestSub.status === "graded") studentStatus = "submitted";
      else if (latestSub.status === "grading") studentStatus = "grading";
      else if (latestSub.status === "failed") studentStatus = "failed";
      else studentStatus = "submitted";
    } else if (isOverdue) {
      studentStatus = "overdue";
    }

    const attemptsUsed = subs.length;
    const canSubmit =
      ti.status === "published" &&
      (!ti.attemptsAllowed || attemptsUsed < ti.attemptsAllowed);

    return {
      ...ti,
      studentStatus,
      canSubmit,
      attemptsUsed,
      attemptsAllowed: ti.attemptsAllowed,
      latestScore: latestSub?.status === "graded" && latestSub.releasedAt ? latestSub.score : null,
      latestMaxScore: latestSub?.status === "graded" && latestSub.releasedAt ? latestSub.maxScore : null,
      latestSubmissionId: latestSub?.id ?? null,
    };
  });

  // 均分要算全部已公布提交，不能只拿最近 10 条（审计 4-9）；口径与成绩页相同（averagePercent）
  const visible = mySubmissions.filter((s) => !s.taskInstance?.course?.deletedAt);
  const released = visible.filter((s) => s.status === "graded" && s.releasedAt && s.score != null);
  const toNumbers = (list: typeof released) =>
    list.map((s) => ({ score: Number(s.score), maxScore: s.maxScore == null ? null : Number(s.maxScore) }));
  const byCourse: Record<string, { releasedCount: number; avgPercent: number | null }> = {};
  for (const courseId of new Set(released.map((s) => s.taskInstance?.courseId).filter((id): id is string => !!id))) {
    const ofCourse = released.filter((s) => s.taskInstance?.courseId === courseId);
    byCourse[courseId] = { releasedCount: ofCourse.length, avgPercent: averagePercent(toNumbers(ofCourse)) };
  }
  const weekAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;

  return {
    courses,
    tasks: taskWithStatus,
    recentSubmissions: mySubmissions.slice(0, 10).map((sub) => {
      const s = { ...sub, taskInstance: undefined }; // 只供上面统计用，不下发
      return s.status === "graded" && s.releasedAt ? s : { ...s, score: null, maxScore: null };
    }),
    gradeStats: {
      overall: { releasedCount: released.length, avgPercent: averagePercent(toNumbers(released)) },
      byCourse,
    },
    // 本周提交数按学生所在时区数，服务端只给最近 8 天的提交时间
    weekSubmissions: visible
      .filter((s) => new Date(s.submittedAt).getTime() >= weekAgo)
      .map((s) => ({ id: s.id, submittedAt: s.submittedAt })),
    announcements,
    scheduleSlots,
  };
}
