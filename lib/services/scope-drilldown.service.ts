import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { LOW_SCORE_PERCENT, latestGradedPerStudent, roundTo, scorePercent } from "@/lib/metrics/scores";
import {
  getAnalyticsV2Diagnosis,
  isRiskChapter,
  getDateFromRange,
  type AnalyticsV2Diagnosis,
  type AnalyticsV2Range,
} from "./analytics-v2.service";
import type { ScopeKey } from "./scope-insights.service";

export interface MissingStudent {
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  taskInstanceId: string;
  taskTitle: string;
}

export interface LowScorer {
  studentId: string;
  studentName: string;
  className: string;
  taskInstanceId: string;
  taskTitle: string;
  normalizedScore: number;
}

export interface PendingSubmission {
  submissionId: string;
  studentId: string;
  studentName: string;
  className: string;
  taskInstanceId: string;
  taskTitle: string;
  dueAt: string;
  submittedAt: string | null;
  status: string;
}

export interface RiskChapterDetail {
  chapterId: string | null;
  title: string;
  completionRate: number | null;
  avgNormalizedScore: number | null;
  instanceCount: number;
  instances: Array<{ id: string; title: string; classId: string; className: string }>;
}

export interface RiskStudentDetail {
  studentId: string;
  studentName: string;
  className: string;
  reason: "not_submitted" | "low_score" | "declining";
  selectedScore: number | null;
  taskInstances: Array<{ id: string; title: string }>;
}

const RESULT_LIMIT = 50;

/** 点开某个数字看明细：范围和页面上那个数字一样，包括「近 7 天 / 近 30 天」 */
export type DrilldownScope = ScopeKey & { range?: AnalyticsV2Range };

function buildInstanceWhere(scope: DrilldownScope): Prisma.TaskInstanceWhereInput {
  const dateFrom = getDateFromRange(scope.range ?? "term", new Date());
  return {
    courseId: scope.courseId,
    status: { not: "draft" },
    ...(scope.chapterId && { chapterId: scope.chapterId }),
    ...(scope.sectionId && { sectionId: scope.sectionId }),
    ...(scope.classIds && scope.classIds.length > 0 ? { classId: { in: scope.classIds } } : {}),
    ...(scope.taskType && { taskType: scope.taskType }),
    ...(scope.taskInstanceId && { id: scope.taskInstanceId }),
    ...(dateFrom && {
      OR: [{ publishedAt: { gte: dateFrom } }, { dueAt: { gte: dateFrom } }, { createdAt: { gte: dateFrom } }],
    }),
  };
}

async function loadDiagnosis(scope: DrilldownScope): Promise<AnalyticsV2Diagnosis> {
  return getAnalyticsV2Diagnosis({
    courseId: scope.courseId,
    chapterId: scope.chapterId,
    sectionId: scope.sectionId,
    classIds: scope.classIds,
    taskType: scope.taskType,
    taskInstanceId: scope.taskInstanceId,
    ...(scope.range && { range: scope.range }),
  });
}

export async function getMissingStudents(scope: DrilldownScope): Promise<MissingStudent[]> {
  const instances = await prisma.taskInstance.findMany({
    where: buildInstanceWhere(scope),
    select: {
      id: true,
      title: true,
      classId: true,
      groupIds: true,
      class: { select: { id: true, name: true } },
      submissions: { where: { deletedAt: null }, select: { studentId: true } },
    },
    take: 200,
  });

  if (instances.length === 0) return [];

  const classIds = Array.from(new Set(instances.map((i) => i.classId)));
  const groupIds = Array.from(new Set(instances.flatMap((i) => i.groupIds)));

  const [classStudents, groups] = await Promise.all([
    classIds.length > 0
      ? prisma.user.findMany({
          where: { role: "student", classId: { in: classIds } },
          select: { id: true, name: true, classId: true },
        })
      : Promise.resolve([]),
    groupIds.length > 0
      ? prisma.studentGroup.findMany({
          where: { id: { in: groupIds } },
          select: {
            id: true,
            classId: true,
            members: {
              select: {
                student: { select: { id: true, name: true, classId: true, role: true } },
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  const classStudentsByClass = new Map<string, Array<{ id: string; name: string }>>();
  for (const student of classStudents) {
    if (!student.classId) continue;
    const arr = classStudentsByClass.get(student.classId) ?? [];
    arr.push({ id: student.id, name: student.name });
    classStudentsByClass.set(student.classId, arr);
  }
  const groupStudentsByGroup = new Map<string, Array<{ id: string; name: string; classId: string }>>();
  for (const group of groups) {
    const members: Array<{ id: string; name: string; classId: string }> = [];
    for (const m of group.members) {
      if (m.student.role !== "student") continue;
      if (m.student.classId !== group.classId) continue;
      members.push({ id: m.student.id, name: m.student.name, classId: m.student.classId });
    }
    groupStudentsByGroup.set(group.id, members);
  }

  const result: MissingStudent[] = [];
  for (const inst of instances) {
    const submittedIds = new Set(inst.submissions.map((s) => s.studentId));
    let assigned: Array<{ id: string; name: string }> = [];
    if (inst.groupIds.length > 0) {
      const seen = new Set<string>();
      for (const gid of inst.groupIds) {
        const members = groupStudentsByGroup.get(gid) ?? [];
        for (const m of members) {
          if (m.classId !== inst.classId) continue;
          if (seen.has(m.id)) continue;
          seen.add(m.id);
          assigned.push({ id: m.id, name: m.name });
        }
      }
    } else {
      assigned = (classStudentsByClass.get(inst.classId) ?? []).map((s) => ({ id: s.id, name: s.name }));
    }
    for (const student of assigned) {
      if (submittedIds.has(student.id)) continue;
      result.push({
        studentId: student.id,
        studentName: student.name,
        classId: inst.classId,
        className: inst.class.name,
        taskInstanceId: inst.id,
        taskTitle: inst.title,
      });
      if (result.length >= RESULT_LIMIT) return result;
    }
  }
  return result;
}

/** 和页面上的均分、「低掌握」同一份数据：每人每个任务看最近一次成绩，离开班级的不算 */
export async function getLowScorers(scope: DrilldownScope, threshold = LOW_SCORE_PERCENT): Promise<LowScorer[]> {
  const diagnosis = await loadDiagnosis(scope);
  return diagnosis.studentInterventions
    .flatMap((row) => (row.reason === "low_score" && row.selectedScore !== null && row.selectedScore < threshold ? [{ row, score: row.selectedScore }] : []))
    .sort((a, b) => a.score - b.score)
    .slice(0, RESULT_LIMIT)
    .map(({ row, score }) => ({
      studentId: row.studentId,
      studentName: row.studentName,
      className: row.className,
      taskInstanceId: row.instanceId,
      taskTitle: row.instanceTitle,
      normalizedScore: roundTo(score, 1),
    }));
}

export async function getPendingReleaseList(scope: DrilldownScope): Promise<PendingSubmission[]> {
  const now = new Date();
  const submissions = await prisma.submission.findMany({
    where: { deletedAt: null,
      releasedAt: null,
      // 和「成绩待发布」那个数一致：只列已经批好的；还在批、批改失败的现在公布不了
      status: "graded",
      releaseSuppressedAt: null,
      // 不跟「近 7 天 / 30 天」走，和那个数一致：很早以前批好、一直没公布的更不能漏
      taskInstance: { ...buildInstanceWhere({ ...scope, range: undefined }), dueAt: { lt: now } },
    },
    select: {
      id: true,
      studentId: true,
      taskInstanceId: true,
      submittedAt: true,
      status: true,
      student: { select: { id: true, name: true } },
      taskInstance: {
        select: {
          id: true,
          title: true,
          dueAt: true,
          class: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { submittedAt: "asc" },
    take: RESULT_LIMIT,
  });

  return submissions
    .filter((s) => s.taskInstance !== null && s.taskInstanceId !== null)
    .map((s) => ({
      submissionId: s.id,
      studentId: s.studentId,
      studentName: s.student.name,
      className: s.taskInstance!.class.name,
      taskInstanceId: s.taskInstanceId!,
      taskTitle: s.taskInstance!.title,
      dueAt: s.taskInstance!.dueAt.toISOString(),
      submittedAt: s.submittedAt ? s.submittedAt.toISOString() : null,
      status: s.status,
    }));
}

export async function getRiskChapters(scope: DrilldownScope): Promise<RiskChapterDetail[]> {
  const diagnosis = await loadDiagnosis(scope);
  const riskChapters = diagnosis.chapterDiagnostics.filter(isRiskChapter);
  const result: RiskChapterDetail[] = [];
  for (const chapter of riskChapters) {
    const instances = diagnosis.instanceDiagnostics
      .filter((inst) => (inst.chapterId ?? null) === (chapter.chapterId ?? null))
      .map((inst) => ({
        id: inst.instanceId,
        title: inst.title,
        classId: inst.classId,
        className: inst.className,
      }));
    result.push({
      chapterId: chapter.chapterId,
      title: chapter.title,
      completionRate: chapter.completionRate,
      avgNormalizedScore: chapter.avgNormalizedScore,
      instanceCount: chapter.instanceCount,
      instances: instances.slice(0, 20),
    });
    if (result.length >= RESULT_LIMIT) break;
  }
  return result;
}

export async function getRiskStudents(scope: DrilldownScope): Promise<RiskStudentDetail[]> {
  const diagnosis = await loadDiagnosis(scope);
  const byStudent = new Map<string, RiskStudentDetail>();
  for (const intervention of diagnosis.studentInterventions) {
    const existing = byStudent.get(intervention.studentId);
    const nextInstance = { id: intervention.instanceId, title: intervention.instanceTitle };
    if (existing) {
      if (!existing.taskInstances.some((t) => t.id === nextInstance.id)) {
        existing.taskInstances.push(nextInstance);
      }
      const reasonOrder: Record<string, number> = { not_submitted: 0, low_score: 1, declining: 2 };
      if (reasonOrder[intervention.reason] < reasonOrder[existing.reason]) {
        existing.reason = intervention.reason;
      }
      const score = intervention.selectedScore ?? Number.POSITIVE_INFINITY;
      const existingScore = existing.selectedScore ?? Number.POSITIVE_INFINITY;
      if (score < existingScore) existing.selectedScore = intervention.selectedScore;
    } else {
      byStudent.set(intervention.studentId, {
        studentId: intervention.studentId,
        studentName: intervention.studentName,
        className: intervention.className,
        reason: intervention.reason,
        selectedScore: intervention.selectedScore,
        taskInstances: [nextInstance],
      });
    }
  }
  return Array.from(byStudent.values())
    .sort((a, b) => {
      const reasonOrder: Record<string, number> = { not_submitted: 0, low_score: 1, declining: 2 };
      const ra = reasonOrder[a.reason];
      const rb = reasonOrder[b.reason];
      if (ra !== rb) return ra - rb;
      const sa = a.selectedScore ?? Number.POSITIVE_INFINITY;
      const sb = b.selectedScore ?? Number.POSITIVE_INFINITY;
      return sa - sb;
    });
}


export interface ScoreBinStudent {
  studentId: string;
  studentName: string;
  className: string;
  classId: string;
  binLabel: string;
  score: number;
  taskInstanceId: string | null;
}

export async function getScoreBinStudents(
  scope: DrilldownScope,
  binLabel: string,
  classFilter?: string,
): Promise<ScoreBinStudent[]> {
  const diagnosis = await loadDiagnosis(scope);
  const bin = diagnosis.scoreDistribution.bins.find((b) => b.label === binLabel);
  if (!bin) return [];
  const result: ScoreBinStudent[] = [];
  for (const bucket of bin.classes) {
    if (classFilter && bucket.classId !== classFilter) continue;
    for (const student of bucket.students) {
      result.push({
        studentId: student.id,
        studentName: student.name,
        className: bucket.classLabel,
        classId: bucket.classId,
        binLabel: bin.label,
        score: student.score,
        taskInstanceId: student.taskInstanceId ?? null,
      });
      if (result.length >= RESULT_LIMIT) return result;
    }
  }
  return result;
}
