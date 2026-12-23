import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { LOW_SCORE_PERCENT } from "@/lib/metrics/scores";
import { getAnalyticsV2Diagnosis } from "@/lib/services/analytics-v2.service";
import { computeLiveAnalytics, countSubmittedStudents, getStudentDashboard } from "@/lib/services/dashboard.service";
import { FAILED_ACTION, failureCode, recordFailure } from "@/lib/services/server-failure-log";

/**
 * 统计对账：数字算错时页面不会报错，只有拿另一种算法重算一遍才看得出来。
 *
 * 每小时挑最近 24 小时有动静的任务、课程和学生，让老师和学生页面用的那几个函数算一遍，
 * 再直接在数据库里用 SQL 按 agent_docs/metrics.md 的口径重算，两边对不上就记一次失败，走同一条开单的路。
 * SQL 故意不用 lib/metrics/scores.ts：用同一段代码算两遍，错了也会一致。
 *
 * 只读；开单和页面上只有「哪个数字」，不含任务、课程和人。对不上的是哪几个，只把内部编号留在自己的数据库里，下次好再对它们。
 * 只在浏览器里算的数字（任务「数据分析」、课程「数据分析」标签）看不到，由 tests/metrics-reconciliation.test.ts
 * 和 tests/e2e/pilot/metric-reconciliation.spec.ts 在上线前对。
 */
export const STATS_METRICS = {
  STATS_TASK_SCORES: "老师仪表盘和任务页的均分、有成绩人数、低于 60% 的人数",
  STATS_TASK_SUBMITTED: "任务的已交人数",
  STATS_COURSE_INSIGHTS: "数据洞察里每个任务的均分和已交人数",
  STATS_STUDENT_AVERAGE: "学生自己看到的平均得分",
  STATS_GRADED_NO_SCORE: "标了已批改、却没有有效分数的作业",
} as const;
export type StatsMetric = keyof typeof STATS_METRICS;

export interface StatsCheckResult {
  at: Date;
  /** 对了多少处 */
  checked: number;
  /** 对不上的数字；算不出来的（程序抛错）也在这里，代码是错误类型 */
  wrong: Array<{ code: string; count: number; ids?: string[] }>;
  /** 每一项都对过了。数据库一时读不到时有几项没对成，那次不能算「对得上」 */
  complete: boolean;
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const EVERY_MS = 55 * 60_000;

/** 从什么时候的数据看起，最多看几个任务、课程、学生；上次对不上的那几个一定要再看 */
interface Scope {
  since: Date;
  again: string[];
  tasks: number;
  courses: number;
  students: number;
}
const USUAL = { tasks: 20, courses: 2, students: 10 };
/** 还有没解决的对不上时，时间拉长，个数也要放宽 */
const REOPENED = { tasks: 60, courses: 6, students: 50 };
/** 每个数字最多记住几个对不上的 */
const REMEMBER = 60;

interface Truth {
  taskInstanceId: string;
  graded: number;
  avg: number | null;
  low: number;
  submitted: number;
}

/** 每个任务的真实数字，直接从数据库算。assignedOnly：只算这个任务布置给的学生（数据洞察的算法）；老任务的 groupIds 是 NULL，也是发给全班 */
async function truthOfTasks(ids: string[], assignedOnly: boolean): Promise<Map<string, Truth>> {
  if (ids.length === 0) return new Map();
  const assigned = assignedOnly
    ? Prisma.sql`JOIN "TaskInstance" t ON t.id = s."taskInstanceId"
        JOIN "User" u ON u.id = s."studentId" AND u.role = 'student' AND u."classId" = t."classId"
          AND (COALESCE(cardinality(t."groupIds"), 0) = 0 OR EXISTS (
            SELECT 1 FROM "StudentGroupMember" m JOIN "StudentGroup" g ON g.id = m."groupId"
            WHERE m."studentId" = u.id AND g.id = ANY(t."groupIds") AND g."classId" = t."classId"))`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{ taskInstanceId: string; graded: number; avg: number | null; low: number; submitted: number }>>(Prisma.sql`
    WITH scoped AS (
      SELECT s."taskInstanceId", s."studentId", s."submittedAt", s.status::text AS status, s.score, s."maxScore"
      FROM "Submission" s ${assigned}
      WHERE s."deletedAt" IS NULL AND s."taskInstanceId" = ANY(${ids})
    ), latest AS (
      SELECT DISTINCT ON ("taskInstanceId", "studentId") "taskInstanceId", score * 100 / "maxScore" AS percent
      FROM scoped
      WHERE status = 'graded' AND score >= 0 AND "maxScore" > 0 AND score <= "maxScore"
      ORDER BY "taskInstanceId", "studentId", "submittedAt" DESC
    )
    SELECT s."taskInstanceId", count(DISTINCT s."studentId")::int AS submitted,
      (SELECT count(*)::int FROM latest l WHERE l."taskInstanceId" = s."taskInstanceId") AS graded,
      (SELECT avg(l.percent)::float8 FROM latest l WHERE l."taskInstanceId" = s."taskInstanceId") AS avg,
      (SELECT count(*)::int FROM latest l WHERE l."taskInstanceId" = s."taskInstanceId" AND l.percent < ${LOW_SCORE_PERCENT}) AS low
    FROM scoped s GROUP BY s."taskInstanceId"`);
  return new Map(rows.map((r) => [r.taskInstanceId, r]));
}

const near = (a: number | null, b: number | null, tolerance: number) =>
  a === null || b === null ? a === b : Math.abs(a - b) <= tolerance;

/** wrong：对不上的有几处；ids：是哪几个任务、课程或学生（按时间查、不限个数的那项不用记） */
type Check = (scope: Scope) => Promise<{ checked: number; wrong: number; ids?: string[] }>;

async function recentTasks({ since, tasks }: Pick<Scope, "since" | "tasks">) {
  const rows = await prisma.submission.findMany({
    where: { deletedAt: null, taskInstanceId: { not: null }, OR: [{ submittedAt: { gte: since } }, { gradedAt: { gte: since } }] },
    select: { taskInstanceId: true, taskInstance: { select: { courseId: true, status: true, course: { select: { deletedAt: true } } } } },
    distinct: ["taskInstanceId"],
    orderBy: { submittedAt: "desc" },
    take: tasks,
  });
  return rows.flatMap((r) => (r.taskInstanceId && r.taskInstance ? [{ id: r.taskInstanceId, ...r.taskInstance }] : []));
}

const taskIds = async (scope: Scope) => [...new Set([...(await recentTasks(scope)).map((t) => t.id), ...scope.again])];

const CHECKS: Record<StatsMetric, Check> = {
  async STATS_TASK_SCORES(scope) {
    const ids = await taskIds(scope);
    const [shown, truth] = await Promise.all([computeLiveAnalytics(ids), truthOfTasks(ids, false)]);
    const wrong = ids.filter((id) => {
      const s = shown.get(id);
      const t = truth.get(id);
      return !near(s?.avgScore ?? null, t?.avg ?? null, 0.011) || (s?.submissionCount ?? 0) !== (t?.graded ?? 0) || (s?.lowScoreStudentCount ?? 0) !== (t?.low ?? 0);
    });
    return { checked: ids.length, wrong: wrong.length, ids: wrong };
  },

  async STATS_TASK_SUBMITTED(scope) {
    const ids = await taskIds(scope);
    const [shown, truth] = await Promise.all([countSubmittedStudents(ids), truthOfTasks(ids, false)]);
    const wrong = ids.filter((id) => (shown.get(id) ?? 0) !== (truth.get(id)?.submitted ?? 0));
    return { checked: ids.length, wrong: wrong.length, ids: wrong };
  },

  async STATS_COURSE_INSIGHTS(scope) {
    const recent = [...new Set((await recentTasks(scope)).flatMap((t) => (t.courseId && !t.course?.deletedAt && t.status !== "draft" ? [t.courseId] : [])))].slice(0, scope.courses);
    const again = scope.again.length ? await prisma.course.findMany({ where: { id: { in: scope.again }, deletedAt: null }, select: { id: true } }) : [];
    let checked = 0;
    let wrong = 0;
    const ids = new Set<string>();
    for (const courseId of new Set([...recent, ...again.map((c) => c.id)])) {
      const { instanceDiagnostics } = await getAnalyticsV2Diagnosis({ courseId });
      const truth = await truthOfTasks(instanceDiagnostics.map((i) => i.instanceId), true);
      for (const shown of instanceDiagnostics) {
        const t = truth.get(shown.instanceId);
        checked++;
        // 数据洞察先把每人的得分率取一位小数再平均，和逐份不取整的差不超过 0.1
        if (!near(shown.avgNormalizedScore, t?.avg ?? null, 0.11) || shown.submittedStudents !== (t?.submitted ?? 0)) {
          wrong++;
          ids.add(courseId);
        }
      }
    }
    return { checked, wrong, ids: [...ids] };
  },

  async STATS_STUDENT_AVERAGE({ since, students: most, again }) {
    const recent = await prisma.submission.findMany({
      where: { deletedAt: null, releasedAt: { gte: since }, status: "graded" },
      select: { studentId: true, student: { select: { classId: true } } },
      distinct: ["studentId"],
      orderBy: { releasedAt: "desc" },
      take: most,
    });
    const before = again.length ? await prisma.user.findMany({ where: { id: { in: again } }, select: { id: true, classId: true } }) : [];
    const students = new Map([...recent.map((r) => [r.studentId, r.student.classId] as const), ...before.map((u) => [u.id, u.classId] as const)]);
    const wrong: string[] = [];
    for (const [studentId, classId] of students) {
      const { gradeStats } = await getStudentDashboard(studentId, classId ?? "");
      const [truth] = await prisma.$queryRaw<Array<{ avg: number | null }>>(Prisma.sql`
        SELECT avg(s.score * 100 / s."maxScore")::float8 AS avg
        FROM "Submission" s LEFT JOIN "TaskInstance" t ON t.id = s."taskInstanceId" LEFT JOIN "Course" c ON c.id = t."courseId"
        WHERE s."deletedAt" IS NULL AND s."studentId" = ${studentId} AND s.status = 'graded' AND s."releasedAt" IS NOT NULL
          AND c."deletedAt" IS NULL AND s.score >= 0 AND s."maxScore" > 0 AND s.score <= s."maxScore"`);
      // 学生看到的是整数
      if (!near(gradeStats.overall.avgPercent, truth?.avg ?? null, 0.51)) wrong.push(studentId);
    }
    return { checked: students.size, wrong: wrong.length, ids: wrong };
  },

  async STATS_GRADED_NO_SCORE({ since }) {
    const where = { deletedAt: null, status: "graded" as const, gradedAt: { gte: since } };
    const [checked, [bad]] = await Promise.all([
      prisma.submission.count({ where }),
      // 交老师复核的（reviewReason）本来就先不给分
      prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
        SELECT count(*)::int AS n FROM "Submission" s
        WHERE s."deletedAt" IS NULL AND s.status = 'graded' AND s."gradedAt" >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND s."reviewReason" IS NULL
          AND (s.score IS NULL OR s."maxScore" IS NULL OR s.score < 0 OR s."maxScore" <= 0 OR s.score > s."maxScore")`),
    ]);
    return { checked, wrong: bad?.n ?? 0 };
  },
};

/**
 * 从什么时候的数据看起。平时看最近 24 小时；上次对不上、还没好时，连同那次看过的数据一起重对，对不上的那几个一定再对一遍，
 * 不然坏数据过一天、或者被新的数据挤出去，就不在范围里了，会误以为已经好了。两次检查可能隔几小时，隔一天多没再出现才算断开。
 */
async function scopeOf(now: Date): Promise<{ scope: Omit<Scope, "again">; again: Map<string, string[]> }> {
  const failures = await prisma.usageEvent.findMany({
    where: { feature: "stats", action: FAILED_ACTION, createdAt: { gte: new Date(now.getTime() - 30 * DAY_MS), lte: now } },
    select: { createdAt: true, metadata: true },
    orderBy: { createdAt: "desc" },
    take: 1_000,
  });
  let start = now.getTime();
  const again = new Map<string, string[]>();
  for (const { createdAt, metadata } of failures) {
    if (start - createdAt.getTime() > 25 * HOUR_MS) break;
    start = createdAt.getTime();
    // 每次都连同上次的一起对过，所以每个数字只看最近那次记的
    const { code, ids } = (metadata ?? {}) as { code?: unknown; ids?: unknown };
    if (typeof code === "string" && !again.has(code)) again.set(code, Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  }
  return { scope: { since: new Date(start - DAY_MS), ...(start === now.getTime() ? USUAL : REOPENED) }, again };
}

const DATABASE_ERROR = /^P\d{4}$|^PrismaClient/;

/** 跑一遍对账。两次取数之间正好有人交卷会看起来对不上，数据库也可能断一下，所以不对的隔一会儿再来一次，还不对才算 */
export async function checkStats(options: { now?: Date; recheckAfterMs?: number } = {}): Promise<StatsCheckResult> {
  const now = options.now ?? new Date();
  const result: StatsCheckResult = { at: now, checked: 0, wrong: [], complete: true };
  const { scope, again } = await scopeOf(now);
  for (const [metric, run] of Object.entries(CHECKS) as Array<[StatsMetric, Check]>) {
    const once = () => run({ ...scope, again: again.get(metric) ?? [] }).catch((error: unknown) => ({ checked: 0, wrong: 1, error }));
    let outcome: { checked: number; wrong: number; ids?: string[]; error?: unknown } = await once();
    if (outcome.wrong > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.recheckAfterMs ?? 3_000));
      outcome = await once();
    }
    result.checked += outcome.checked;
    if (outcome.error !== undefined) {
      console.error(`[stats-check] ${metric} 算不出来:`, outcome.error);
      // 数据库读不到不是统计算错，别的功能会报出来
      if (DATABASE_ERROR.test(failureCode(outcome.error))) result.complete = false;
      else result.wrong.push({ code: failureCode(outcome.error), count: 1 });
    } else if (outcome.wrong > 0) result.wrong.push({ code: metric, count: outcome.wrong, ...(outcome.ids ? { ids: outcome.ids.slice(0, REMEMBER) } : {}) });
  }
  return result;
}

const STATE_KEY = Symbol.for("finsim.stats-check");
type State = { last?: StatsCheckResult; running?: Promise<StatsCheckResult> };
const state = () => ((globalThis as unknown as Record<symbol, State | undefined>)[STATE_KEY] ??= {});

/** 一小时最多对一次（服务器只有 2 核）；对不上的记进功能失败，之后由 feature-health 开单 */
export async function hourlyStatsCheck(now = new Date()): Promise<StatsCheckResult> {
  const s = state();
  if (s.last && now.getTime() - s.last.at.getTime() < EVERY_MS) return s.last;
  s.running ??= (async () => {
    try {
      const result = await checkStats({ now });
      for (const { code, ids } of result.wrong) await recordFailure({ source: "check", feature: "stats", route: "check:stats", code, ...(ids ? { ids } : {}) });
      s.last = result;
      return result;
    } finally {
      s.running = undefined;
    }
  })();
  return s.running;
}

export function __resetStatsCheck() {
  Object.assign(state(), { last: undefined, running: undefined });
}
