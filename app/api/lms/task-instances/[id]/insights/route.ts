import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/guards";
import { assertTaskInstanceReadableTeacherOnly } from "@/lib/auth/resource-access";
import { prisma } from "@/lib/db/prisma";
import { success, notFound, handleServiceError } from "@/lib/api-utils";
import { taskTotalPoints } from "@/lib/utils/task-points";
import { resolveTaskForRunner } from "@/lib/utils/task-snapshot";
import { alignEvaluation, dimensionAverage, instanceCriteria } from "@/lib/utils/task-frozen-criteria";
import { SCORE_BANDS, latestGradedPerStudent, roundTo, scoreBandIndex, scorePercent } from "@/lib/metrics/scores";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole(["teacher", "admin"]);
  if (result.error) return result.error;

  try {
    const { id } = await params;
    const { user } = result.session;
    await assertTaskInstanceReadableTeacherOnly(id, {
      id: user.id,
      role: user.role,
      classId: user.classId,
    });

    // Get the task instance with task details
    const instance = await prisma.taskInstance.findUnique({
      where: { id },
      include: {
        task: {
          include: {
            scoringCriteria: { orderBy: { order: "asc" } },
            quizQuestions: { select: { points: true } },
          },
        },
        class: { select: { id: true, name: true } },
      },
    });
    if (!instance) return notFound("任务不存在");

    // Get all submissions with their type-specific data
    const submissions = await prisma.submission.findMany({
      where: { taskInstanceId: id, deletedAt: null },
      include: {
        student: { select: { id: true, name: true, email: true } },
        simulationSubmission: true,
        quizSubmission: true,
        subjectiveSubmission: true,
      },
      orderBy: { submittedAt: "desc" },
    });

    // 与任务「数据分析」同一口径（lib/metrics/scores.ts）：每个学生取最近一次已批改的有效成绩
    const gradedSubs = latestGradedPerStudent(submissions);
    const totalSubmissions = submissions.length;
    const gradedCount = gradedSubs.length;
    const avgScore = gradedCount > 0
      ? roundTo(gradedSubs.reduce((sum, s) => sum + Number(s.score), 0) / gradedCount, 1)
      : 0;
    // 满分与批改同一口径（测验 = 各题分值之和），不再缺省成 100（体检 4-1）
    const maxScore = taskTotalPoints(resolveTaskForRunner({ taskSnapshot: instance.taskSnapshot, task: instance.task }).task)
      ?? (gradedSubs[0]?.maxScore != null ? Number(gradedSubs[0].maxScore) : null);

    // 分数分布：按得分率分 6 档，与任务「数据分析」相同（SCORE_BANDS）
    const distribution = SCORE_BANDS.map((band) => ({
      range: band.label,
      min: band.min,
      max: band.max,
      count: 0,
      students: [] as Array<{ id: string; name: string; score: number }>,
    }));

    for (const sub of gradedSubs) {
      const bucketIdx = scoreBandIndex(scorePercent(sub.score, sub.maxScore)!);
      if (bucketIdx < 0) continue;
      distribution[bucketIdx].count++;
      distribution[bucketIdx].students.push({
        id: sub.student.id,
        name: sub.student.name,
        score: Number(sub.score!),
      });
    }

    // Per-criterion analysis (from evaluation JSON)
    const criteria = instanceCriteria(instance);
    const criteriaStats = criteria.map(criterion => {
      const scores: Array<{ submissionId: string; studentId: string; studentName: string; score: number; maxScore: number; comment: string }> = [];

      for (const sub of gradedSubs) {
        // Get evaluation from the type-specific submission
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let evaluation: any = null;
        if (sub.simulationSubmission?.evaluation) evaluation = sub.simulationSubmission.evaluation;
        else if (sub.quizSubmission?.evaluation) evaluation = sub.quizSubmission.evaluation;
        else if (sub.subjectiveSubmission?.evaluation) evaluation = sub.subjectiveSubmission.evaluation;
        evaluation = alignEvaluation(evaluation, sub.taskSnapshot, criteria);

        if (evaluation?.rubricBreakdown) {
          const breakdown = evaluation.rubricBreakdown.find(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (b: any) => b.criterionId === criterion.id
          );
          if (breakdown) {
            scores.push({
              submissionId: sub.id,
              studentId: sub.student.id,
              studentName: sub.student.name,
              score: breakdown.score,
              maxScore: breakdown.maxScore || criterion.maxPoints,
              comment: breakdown.comment || "",
            });
          }
        }
      }

      // 发布后才加的维度，还没有人按它批过：是「没有数据」，不是 0 分
      const avgCriterionScore = dimensionAverage(scores, criterion.maxPoints);

      // Sort by score rate ascending for weakness ranking（满分改过的旧批改也能比）
      const rate = (s: { score: number; maxScore: number }) => (s.maxScore > 0 ? s.score / s.maxScore : 0);
      const weakStudents = [...scores].sort((a, b) => rate(a) - rate(b));

      return {
        criterionId: criterion.id,
        criterionName: criterion.name,
        maxPoints: criterion.maxPoints,
        description: criterion.description,
        avgScore: avgCriterionScore,
        scores,
        weakStudents: weakStudents.slice(0, 10),
      };
    });

    // Sort criteria by average score ascending (weakest dimensions first)
    const ratio = (c: { avgScore: number | null; maxPoints: number }) => (c.maxPoints > 0 ? (c.avgScore ?? 0) / c.maxPoints : 0);
    const weaknessByDimension = criteriaStats.filter((c) => c.avgScore !== null).sort((a, b) => ratio(a) - ratio(b));

    return success({
      instance: {
        id: instance.id,
        title: instance.title,
        taskType: instance.taskType,
        status: instance.status,
        className: instance.class.name,
      },
      stats: {
        totalSubmissions,
        gradedCount,
        avgScore,
        maxScore,
        highestScore: gradedSubs.length > 0 ? Math.max(...gradedSubs.map(s => Number(s.score!))) : 0,
        lowestScore: gradedSubs.length > 0 ? Math.min(...gradedSubs.map(s => Number(s.score!))) : 0,
      },
      distribution,
      criteriaStats,
      weaknessByDimension,
      submissions: submissions.map(s => ({
        id: s.id,
        studentId: s.student.id,
        studentName: s.student.name,
        status: s.status,
        score: s.score !== null ? Number(s.score) : null,
        maxScore: s.maxScore !== null ? Number(s.maxScore) : null,
        submittedAt: s.submittedAt,
        gradedAt: s.gradedAt,
      })),
    });
  } catch (err) {
    return handleServiceError(err);
  }
}
