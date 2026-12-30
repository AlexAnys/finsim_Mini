// Pure data transforms for the teacher dashboard.
// Kept framework-free so they can be unit-tested without React / Next.

import { LOW_SCORE_PERCENT, scorePercent } from "@/lib/metrics/scores";
import { getCurrentWeekNumber, isSlotActiveForWeek } from "@/lib/utils/schedule-dates";
import { courseClassLabel } from "@/lib/utils/teacher-courses-transforms";

export type TeacherTaskType = "simulation" | "quiz" | "subjective";

/* eslint-disable @typescript-eslint/no-explicit-any */
type RawTaskInstance = Record<string, any>;
type RawSubmission = Record<string, any>;
type RawScheduleSlot = Record<string, any>;
type RawCourse = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

// ============================================
// KPI computations
// ============================================

export interface KpiSummary {
  classCount: number;
  studentCount: number;
  submittedThisWeek: number;
  completionRate: number | null; // 0-100 or null if no baseline
  pendingCount: number;
  waitingCount: number;
  failedCount: number;
  failedInstanceId: string | null;
  avgScore: number | null;
  avgScoreDelta: number | null;
  weakInstanceCount: number;
}

/** 交过的人数：同一学生交多次只算一人（服务端 submittedStudentCount，旧数据退回提交份数）。 */
function submittedStudents(ti: RawTaskInstance): number {
  return Number(ti.submittedStudentCount ?? ti._count?.submissions ?? 0);
}

// 薄弱任务 = 均分低于 LOW_SCORE_PERCENT（lib/metrics/scores.ts）的任务。
// analytics 只在有已批改提交时才有；submissionCount 明确为 0 的不算。
function isWeakInstance(ti: RawTaskInstance): boolean {
  const v = ti.analytics?.avgScore;
  if (v == null || v === "" || Number(ti.analytics?.submissionCount ?? 1) === 0) return false;
  const avg = Number(v);
  return Number.isFinite(avg) && avg < LOW_SCORE_PERCENT;
}

export function buildKpiSummary(args: {
  courses: RawCourse[];
  taskInstances: RawTaskInstance[];
  /** 近几周的全部提交（服务端 periodSubmissions），不能用只有 10 条的 recentSubmissions */
  periodSubmissions: RawSubmission[];
  statsPendingCount: number;
  now?: Date;
}): KpiSummary {
  const now = args.now ?? new Date();
  const weekStart = startOfWeek(now);
  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(lastWeekStart.getDate() - 7);

  const classIds = new Set<string>();
  for (const c of args.courses) {
    if (c.class?.id) classIds.add(String(c.class.id));
    const nested = c.classes;
    if (Array.isArray(nested)) {
      for (const cc of nested) {
        if (cc?.class?.id) classIds.add(String(cc.class.id));
      }
    }
  }
  // Sum student counts across distinct classes (User.classId is single-valued,
  // so each class's _count.students is disjoint and can be summed).
  const classSizeById = new Map<string, number>();
  // 还没发过任务的班也算，和「我的课程」页的学生总数一致
  for (const c of args.courses) {
    for (const cc of Array.isArray(c.classes) ? c.classes : []) {
      const n = Number(cc?.class?._count?.students);
      if (cc?.class?.id && Number.isFinite(n)) classSizeById.set(String(cc.class.id), n);
    }
  }
  for (const ti of args.taskInstances) {
    const cid = ti.class?.id ? String(ti.class.id) : null;
    if (!cid) continue;
    const n = Number(ti.class?._count?.students);
    if (!Number.isFinite(n)) continue;
    const prev = classSizeById.get(cid);
    if (prev == null || n > prev) classSizeById.set(cid, n);
  }
  let studentCount = 0;
  for (const n of classSizeById.values()) studentCount += n;

  const thisWeekSubs = args.periodSubmissions.filter((s) => {
    const ts = s.submittedAt ? new Date(s.submittedAt).getTime() : 0;
    return ts >= weekStart.getTime();
  });
  const submittedThisWeek = thisWeekSubs.length;

  const completionRate = computeCompletionRate(args.taskInstances);

  // Avg score = average of analytics.avgScore across published instances.
  const scored = args.taskInstances
    .map((ti) => ti.analytics?.avgScore)
    .filter((v): v is number | string => v != null && v !== "")
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
  const avgScore =
    scored.length > 0
      ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10
      : null;

  // delta = avg score from this-week-graded submissions - last-week's.
  const avgScoreDelta = computeWeeklyScoreDelta(
    args.periodSubmissions,
    weekStart,
    lastWeekStart,
  );

  // pendingCount 包含批改失败。periodSubmissions 也含超过 9 周的全部未处理提交。
  let failedCount = 0;
  let failedInstanceId: string | null = null;
  const failures = new Map<string, number>();
  let mostFailures = 0;
  for (const submission of args.periodSubmissions) {
    if (submission.status !== "failed") continue;
    failedCount++;
    const id = submission.taskInstanceId;
    if (!id) continue;
    const count = (failures.get(id) ?? 0) + 1;
    failures.set(id, count);
    if (count > mostFailures) {
      mostFailures = count;
      failedInstanceId = id;
    }
  }

  // 与下方「薄弱任务」列表同一口径
  const weakInstanceCount = args.taskInstances.filter(isWeakInstance).length;

  return {
    classCount: classIds.size,
    studentCount,
    submittedThisWeek,
    completionRate,
    pendingCount: args.statsPendingCount,
    waitingCount: Math.max(0, args.statsPendingCount - failedCount),
    failedCount,
    failedInstanceId,
    avgScore,
    avgScoreDelta,
    weakInstanceCount,
  };
}

function computeCompletionRate(
  taskInstances: RawTaskInstance[],
): number | null {
  let total = 0;
  let submitted = 0;
  for (const ti of taskInstances) {
    if (ti.status !== "published") continue;
    const classSize = Number(ti.class?._count?.students ?? 0);
    if (classSize > 0) {
      total += classSize;
      submitted += Math.min(submittedStudents(ti), classSize);
    }
  }
  if (total === 0) return null;
  return Math.round((submitted / total) * 100);
}

function computeWeeklyScoreDelta(
  subs: RawSubmission[],
  weekStart: Date,
  lastWeekStart: Date,
): number | null {
  const thisWeek: number[] = [];
  const lastWeek: number[] = [];
  for (const s of subs) {
    // 批改失败的提交分数存的是 0，不是真的零分
    if (s.status !== "graded") continue;
    const norm = scorePercent(s.score, s.maxScore);
    if (norm === null) continue;
    const ts = s.gradedAt
      ? new Date(s.gradedAt).getTime()
      : s.submittedAt
        ? new Date(s.submittedAt).getTime()
        : 0;
    if (ts >= weekStart.getTime()) thisWeek.push(norm);
    else if (ts >= lastWeekStart.getTime()) lastWeek.push(norm);
  }
  if (thisWeek.length === 0 || lastWeek.length === 0) return null;
  const thisAvg = thisWeek.reduce((a, b) => a + b, 0) / thisWeek.length;
  const lastAvg = lastWeek.reduce((a, b) => a + b, 0) / lastWeek.length;
  return Math.round((thisAvg - lastAvg) * 10) / 10;
}

// ============================================
// Attention list (优先待办 / 需要你关注)
// ============================================

export interface AttentionItem {
  id: string;
  taskType: TeacherTaskType;
  title: string;
  courseId: string | null;
  courseTitle: string;
  className: string | null;
  dueAt: string | null;
  submissionCount: number;
  classSize: number;
  isOverdue: boolean;
  urgent: boolean;
  hrefInstance: string;
}

export function buildAttentionItems(
  taskInstances: RawTaskInstance[],
  now: Date = new Date(),
): AttentionItem[] {
  const published = taskInstances.filter((ti) => ti.status === "published");

  const scored = published.map((ti) => ({
    ti,
    urgency: urgencyScore(ti, now),
  }));
  scored.sort((a, b) => b.urgency - a.urgency);

  return scored.slice(0, 4).map(({ ti }) => {
    const dueAt = ti.dueAt ? new Date(ti.dueAt) : null;
    const isOverdue = dueAt ? dueAt.getTime() < now.getTime() : false;
    const hoursLeft = dueAt
      ? (dueAt.getTime() - now.getTime()) / 3_600_000
      : Infinity;
    const urgent = isOverdue || (hoursLeft >= 0 && hoursLeft <= 24);
    return {
      id: String(ti.id),
      taskType: (ti.task?.taskType ??
        ti.taskType ??
        "subjective") as TeacherTaskType,
      title: ti.title ?? ti.task?.taskName ?? "未命名任务",
      courseId: ti.course?.id ?? null,
      courseTitle: ti.course?.courseTitle ?? "",
      className: ti.class?.name ?? null,
      dueAt: ti.dueAt ?? null,
      submissionCount: submittedStudents(ti),
      classSize: Number(ti.class?._count?.students ?? 0),
      isOverdue,
      urgent,
      hrefInstance: `/teacher/instances/${ti.id}`,
    };
  });
}

function urgencyScore(ti: RawTaskInstance, now: Date): number {
  // Higher = more urgent. Factors:
  // - overdue +100
  // - <24h left +60
  // - < 7d left: (7 - days) * 8
  // - submission ratio (close to finished = less urgent; zero submissions + overdue = high)
  const due = ti.dueAt ? new Date(ti.dueAt) : null;
  let score = 0;
  if (due) {
    const hoursLeft = (due.getTime() - now.getTime()) / 3_600_000;
    if (hoursLeft < 0) score += 100;
    else if (hoursLeft <= 24) score += 60;
    else if (hoursLeft <= 24 * 7) score += (7 - hoursLeft / 24) * 8;
  }
  const classSize = Number(ti.class?._count?.students ?? 0);
  const subs = submittedStudents(ti);
  if (classSize > 0) {
    const rate = Math.min(subs / classSize, 1);
    score += (1 - rate) * 20;
  }
  return score;
}

// ============================================
// Task timeline (B5 · 任务列表 — 时间线 + filter，替代 4 条上限的 attention list)
// ============================================

export type TaskTimelineGroup = "overdue" | "today" | "thisWeek" | "nextWeek" | "later";
export type TaskSlotPosition = "pre" | "in" | "post";

export interface TaskTimelineItem {
  id: string;
  taskType: TeacherTaskType;
  title: string;
  courseId: string | null;
  courseTitle: string;
  classId: string | null;
  className: string | null;
  dueAt: string | null;
  submissionCount: number;
  classSize: number;
  /** 完成度 0-100（基于 classSize / submissionCount） */
  completionRate: number;
  /** 百分制均分（来自 analytics.avgScore），未批改时为 null */
  avgScore: number | null;
  /** 原始分均分和满分（所有份数满分相同时才有）；有就显示「原始分/满分」（体检 D6） */
  avgRaw: number | null;
  maxScore: number | null;
  /** 章节标题 */
  chapterTitle: string | null;
  /** 小节标题 */
  sectionTitle: string | null;
  /** 课前/课中/课后 */
  slot: TaskSlotPosition | null;
  isOverdue: boolean;
  urgent: boolean;
  group: TaskTimelineGroup;
  hrefInstance: string;
}

export interface TaskTimelineFilters {
  /** courseId 精确匹配；undefined / null = 不过滤 */
  courseId?: string | null;
  /** 任务类型精确匹配；undefined = 不过滤 */
  taskType?: TeacherTaskType | null;
}

export interface CourseFilterOption {
  id: string;
  title: string;
}

/**
 * 抽取课程下拉选项（去重 + 排序）。
 * 数据源：当前 publishe 的 taskInstance 上挂的 course 信息。
 */
export function buildCourseFilterOptions(
  taskInstances: RawTaskInstance[],
): CourseFilterOption[] {
  const seen = new Map<string, string>();
  for (const ti of taskInstances) {
    if (ti.status !== "published") continue;
    const id = ti.course?.id ? String(ti.course.id) : null;
    const title = ti.course?.courseTitle;
    if (!id || !title) continue;
    if (!seen.has(id)) seen.set(id, String(title));
  }
  return Array.from(seen.entries())
    .map(([id, title]) => ({ id, title }))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
}

/**
 * 构建任务时间线列表。
 *
 * 行为：
 * - 仅包含 `status=published` 的实例。
 * - 过滤 filters.courseId / filters.taskType（任一为空 = 不过滤）。
 * - 按 dueAt 升序（已过期排在前，便于教师优先处理）。
 * - 加 group 字段（overdue / today / thisWeek / nextWeek / later），UI 用于软分组分隔条。
 * - 不限制条数（B5 spec 要求滚动列表 + 包含未来 7 天）。
 */
export function buildTaskTimelineItems(
  taskInstances: RawTaskInstance[],
  filters: TaskTimelineFilters = {},
  now: Date = new Date(),
): TaskTimelineItem[] {
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(todayStart);
  todayEnd.setDate(todayEnd.getDate() + 1);

  const weekEnd = new Date(todayStart);
  // 本周末 = 本周日 23:59:59.999
  const dayOfWeekMon0 = (todayStart.getDay() + 6) % 7; // Mon=0..Sun=6
  weekEnd.setDate(weekEnd.getDate() + (6 - dayOfWeekMon0) + 1); // 下周一 00:00
  const nextWeekEnd = new Date(weekEnd);
  nextWeekEnd.setDate(nextWeekEnd.getDate() + 7); // 下下周一 00:00

  const filtered = taskInstances.filter((ti) => {
    if (ti.status !== "published") return false;
    if (filters.courseId) {
      const ciid = ti.course?.id ? String(ti.course.id) : null;
      if (ciid !== filters.courseId) return false;
    }
    if (filters.taskType) {
      const tt = (ti.task?.taskType ?? ti.taskType ?? null) as
        | TeacherTaskType
        | null;
      if (tt !== filters.taskType) return false;
    }
    return true;
  });

  const items = filtered.map((ti) => {
    const dueAt = ti.dueAt ? new Date(ti.dueAt) : null;
    const isOverdue = dueAt ? dueAt.getTime() < now.getTime() : false;
    const hoursLeft = dueAt
      ? (dueAt.getTime() - now.getTime()) / 3_600_000
      : Infinity;
    const urgent = isOverdue || (hoursLeft >= 0 && hoursLeft <= 24);
    const submissionCount = submittedStudents(ti);
    const classSize = Number(ti.class?._count?.students ?? 0);
    const completionRate =
      classSize > 0
        ? Math.min(100, Math.round((submissionCount / classSize) * 100))
        : 0;
    const rawAvg = ti.analytics?.avgScore;
    let avgScore: number | null = null;
    if (rawAvg != null) {
      const n = Number(rawAvg);
      if (Number.isFinite(n)) {
        avgScore = Math.round(n * 10) / 10;
      }
    }
    const avgRaw = avgScore != null && ti.analytics?.avgRaw != null ? Number(ti.analytics.avgRaw) : null;
    const maxScore = avgRaw != null && ti.analytics?.maxScore != null ? Number(ti.analytics.maxScore) : null;

    let group: TaskTimelineGroup = "later";
    if (!dueAt) {
      group = "later";
    } else if (isOverdue) {
      group = "overdue";
    } else if (dueAt.getTime() < todayEnd.getTime()) {
      group = "today";
    } else if (dueAt.getTime() < weekEnd.getTime()) {
      group = "thisWeek";
    } else if (dueAt.getTime() < nextWeekEnd.getTime()) {
      group = "nextWeek";
    } else {
      group = "later";
    }

    const rawSlot = ti.slot;
    const slot: TaskSlotPosition | null =
      rawSlot === "pre" || rawSlot === "in" || rawSlot === "post"
        ? rawSlot
        : null;

    return {
      id: String(ti.id),
      taskType: (ti.task?.taskType ??
        ti.taskType ??
        "subjective") as TeacherTaskType,
      title: ti.title ?? ti.task?.taskName ?? "未命名任务",
      courseId: ti.course?.id ?? null,
      courseTitle: ti.course?.courseTitle ?? "",
      classId: ti.class?.id ?? null,
      className: ti.class?.name ?? null,
      dueAt: ti.dueAt ? new Date(ti.dueAt).toISOString() : null,
      submissionCount,
      classSize,
      completionRate,
      avgScore,
      avgRaw: maxScore != null ? avgRaw : null,
      maxScore,
      chapterTitle: ti.chapter?.title ?? null,
      sectionTitle: ti.section?.title ?? null,
      slot,
      isOverdue,
      urgent,
      group,
      hrefInstance: `/teacher/instances/${ti.id}`,
    } satisfies TaskTimelineItem;
  });

  // 排序：已过期 → 今天 → 本周 → 下周 → 之后；同组内按 dueAt 升序（无 dueAt 排末尾）
  const groupOrder: Record<TaskTimelineGroup, number> = {
    overdue: 0,
    today: 1,
    thisWeek: 2,
    nextWeek: 3,
    later: 4,
  };
  items.sort((a, b) => {
    const g = groupOrder[a.group] - groupOrder[b.group];
    if (g !== 0) return g;
    const ad = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
    const bd = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
    return ad - bd;
  });

  return items;
}

export const TASK_TIMELINE_GROUP_LABEL: Record<TaskTimelineGroup, string> = {
  overdue: "已过期",
  today: "今天",
  thisWeek: "本周",
  nextWeek: "下周",
  later: "之后",
};

export const TASK_SLOT_POSITION_LABEL: Record<TaskSlotPosition, string> = {
  pre: "课前",
  in: "课中",
  post: "课后",
};

// ============================================
// Weak instances (降级 from 薄弱概念)
// ============================================

export interface WeakInstance {
  id: string;
  title: string;
  courseId: string | null;
  courseTitle: string;
  /** 均分（得分率，0-100） */
  avgPercent: number;
  /** 最近一次得分率低于 60% 的学生人数（真实人数，不是估算） */
  lowScoreStudentCount: number;
  href: string;
}

/** 均分低于 60% 的任务，均分从低到高；与 KPI「薄弱任务」同一口径（体检 4-4）。 */
export function buildWeakInstances(
  taskInstances: RawTaskInstance[],
  limit: number = 3,
): WeakInstance[] {
  return taskInstances
    .filter(isWeakInstance)
    .map((ti) => ({
      id: String(ti.id),
      title: ti.title ?? ti.task?.taskName ?? "未命名任务",
      courseId: ti.course?.id ?? null,
      courseTitle: ti.course?.courseTitle ?? "",
      avgPercent: Math.round(Number(ti.analytics?.avgScore)),
      lowScoreStudentCount: Number(ti.analytics?.lowScoreStudentCount ?? 0),
      href: `/teacher/instances/${ti.id}/insights`,
    }))
    .sort((a, b) => a.avgPercent - b.avgPercent)
    .slice(0, limit);
}

// ============================================
// Today's schedule
// ============================================

export interface TeacherTodaySlot {
  id: string;
  courseId: string;
  courseTitle: string;
  className: string | null;
  timeLabel: string;
  classroom: string | null;
  inProgress: boolean;
}

export function buildTodaySchedule(
  scheduleSlots: RawScheduleSlot[],
  isActiveForWeek: (slot: RawScheduleSlot) => boolean,
  now: Date = new Date(),
): TeacherTodaySlot[] {
  const jsDay = now.getDay();
  const todayDayOfWeek = jsDay === 0 ? 7 : jsDay;
  const nowMin = now.getHours() * 60 + now.getMinutes();

  return scheduleSlots
    .filter((s) => s.dayOfWeek === todayDayOfWeek)
    .filter((s) => isActiveForWeek(s))
    .map((s) => {
      const inProgress = computeInProgress(s.timeLabel, nowMin);
      return {
        id: String(s.id),
        courseId: String(s.course?.id ?? s.courseId ?? ""),
        courseTitle: s.course?.courseTitle ?? "未知课程",
        className: courseClassLabel(s.course),
        timeLabel: s.timeLabel ?? "",
        classroom: s.classroom ?? null,
        inProgress,
      };
    })
    .sort((a, b) => a.timeLabel.localeCompare(b.timeLabel));
}

function computeInProgress(timeLabel: unknown, nowMin: number): boolean {
  if (typeof timeLabel !== "string") return false;
  const match = timeLabel.match(/(\d{1,2}):(\d{2})[^\d]+(\d{1,2}):(\d{2})/);
  if (!match) return false;
  const [, sh, sm, eh, em] = match;
  const startMin = Number(sh) * 60 + Number(sm);
  const endMin = Number(eh) * 60 + Number(em);
  return nowMin >= startMin && nowMin < endMin;
}

// ============================================
// Upcoming schedule (B4 · 近期课表 — 未来 N 节课，含今天 + 之后)
// ============================================

export interface TeacherUpcomingSlot {
  id: string;
  courseId: string;
  courseTitle: string;
  className: string | null;
  timeLabel: string; // 完整时段（08:00-09:40）
  startTime: string; // 起始时间（08:00）— 用于卡片显示
  classroom: string | null;
  /** ISO date string (yyyy-MM-dd) of the actual class occurrence */
  date: string;
  /** Display label like "4/26"  */
  dateLabel: string;
  /** "周一" / "周日" */
  weekdayLabel: string;
  /** True when this slot is happening today (and may be in progress) */
  isToday: boolean;
  /** True when slot is currently within timeLabel window */
  inProgress: boolean;
}

const WEEKDAY_LABELS_FULL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/**
 * 构建未来 N 节课的列表（含今天 + 之后日期，按时间升序）。
 *
 * 算法：
 * 1. 对每条 slot 在未来 14 天内查找下一次发生（dayOfWeek + week-active 条件 + 时间未过）。
 * 2. 候选条目按 (date asc, slot start time asc) 排序。
 * 3. 取前 count 条返回。
 *
 * 与 buildTodaySchedule 不同：本函数返回多日数据 + 包含 date/weekday 字段。
 */
export function buildUpcomingSchedule(
  scheduleSlots: RawScheduleSlot[],
  count: number = 4,
  now: Date = new Date(),
): TeacherUpcomingSlot[] {
  const candidates: TeacherUpcomingSlot[] = [];
  const HORIZON_DAYS = 14;
  const nowMin = now.getHours() * 60 + now.getMinutes();

  for (const slot of scheduleSlots) {
    const semesterRaw = slot.course?.semesterStartDate;
    const semesterStart = semesterRaw ? new Date(semesterRaw) : null;
    const startWeek = Number(slot.startWeek ?? 1);
    const endWeek = Number(slot.endWeek ?? 20);
    const weekType = (slot.weekType ?? "all") as "all" | "odd" | "even";
    const slotDayOfWeek = Number(slot.dayOfWeek ?? 0);
    if (slotDayOfWeek < 1 || slotDayOfWeek > 7) continue;

    const startTime = parseStartTime(slot.timeLabel);

    for (let dayOffset = 0; dayOffset < HORIZON_DAYS; dayOffset++) {
      const candidateDate = new Date(now);
      candidateDate.setHours(0, 0, 0, 0);
      candidateDate.setDate(candidateDate.getDate() + dayOffset);

      const candDayOfWeek = candidateDate.getDay() === 0 ? 7 : candidateDate.getDay();
      if (candDayOfWeek !== slotDayOfWeek) continue;

      // 起止周和单双周按上课那天算（没填开学日的不约束），和课表页、课程卡片用同一个算法
      if (semesterStart && !isSlotActiveForWeek(getCurrentWeekNumber(semesterStart, candidateDate), startWeek, endWeek, weekType)) continue;

      // 今天的时段如果起始时间已过，跳过（避免显示已结束的课）
      if (dayOffset === 0 && startTime != null && startTime < nowMin) {
        const endTime = parseEndTime(slot.timeLabel);
        if (endTime == null || endTime <= nowMin) continue;
      }

      const dateIso = [candidateDate.getFullYear(), candidateDate.getMonth() + 1, candidateDate.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
      const dateLabel = `${candidateDate.getMonth() + 1}/${candidateDate.getDate()}`;
      const weekdayLabel = WEEKDAY_LABELS_FULL[candidateDate.getDay()];
      const isToday = dayOffset === 0;
      const inProgress = isToday ? computeInProgress(slot.timeLabel, nowMin) : false;
      const startTimeLabel = formatTime(startTime);

      candidates.push({
        id: String(slot.id),
        courseId: String(slot.course?.id ?? slot.courseId ?? ""),
        courseTitle: slot.course?.courseTitle ?? "未知课程",
        className: courseClassLabel(slot.course),
        timeLabel: slot.timeLabel ?? "",
        startTime: startTimeLabel,
        classroom: slot.classroom ?? null,
        date: dateIso,
        dateLabel,
        weekdayLabel,
        isToday,
        inProgress,
      });
      break; // each slot contributes only its next occurrence
    }
  }

  candidates.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.startTime.localeCompare(b.startTime);
  });

  // 去重：当 DB 中存在视觉上等价的 slot 行（同一课程或同一标题/班级/时间/日期），
  // 仪表盘只显示一条以避免"10:00 个人理财规划"重复出现 3 行的体验问题。
  // 主键含 slot.id + 日期；视觉键含 (courseTitle, className, timeLabel, date)。
  const seen = new Set<string>();
  const deduped: TeacherUpcomingSlot[] = [];
  const merged: Array<{ keptSlotId: string; date: string; droppedSlotIds: string[] }> = [];
  const visualToKept = new Map<string, { keptSlotId: string; date: string }>();
  for (const slot of candidates) {
    const primaryKey = `${slot.id}|${slot.date}`;
    const visualKey = `${slot.courseTitle}|${slot.className ?? ""}|${slot.timeLabel}|${slot.date}`;
    if (seen.has(primaryKey) || seen.has(visualKey)) {
      // 记录被合并掉的源 slotId（仅日志，不写库 — 数据层不动）
      const kept = visualToKept.get(visualKey);
      if (kept && kept.keptSlotId !== slot.id) {
        let entry = merged.find(
          (m) => m.keptSlotId === kept.keptSlotId && m.date === kept.date,
        );
        if (!entry) {
          entry = { keptSlotId: kept.keptSlotId, date: kept.date, droppedSlotIds: [] };
          merged.push(entry);
        }
        entry.droppedSlotIds.push(slot.id);
      }
      continue;
    }
    seen.add(primaryKey);
    seen.add(visualKey);
    visualToKept.set(visualKey, { keptSlotId: slot.id, date: slot.date });
    deduped.push(slot);
  }

  if (merged.length > 0 && typeof console !== "undefined") {
    console.debug("[buildUpcomingSchedule] merged visually-equivalent slots", merged);
  }

  return deduped.slice(0, count);
}

function parseStartTime(timeLabel: unknown): number | null {
  if (typeof timeLabel !== "string") return null;
  const match = timeLabel.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const [, h, m] = match;
  return Number(h) * 60 + Number(m);
}

function parseEndTime(timeLabel: unknown): number | null {
  if (typeof timeLabel !== "string") return null;
  const match = timeLabel.match(/(\d{1,2}):(\d{2})[^\d]+(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const [, , , eh, em] = match;
  return Number(eh) * 60 + Number(em);
}

function formatTime(min: number | null): string {
  if (min == null) return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// ============================================
// Activity feed
// ============================================

export interface ActivityItem {
  id: string;
  who: string;
  action: "graded" | "submitted";
  taskName: string;
  taskType: TeacherTaskType;
  time: string; // ISO
  score: number | null;
  maxScore: number | null;
}

export function buildActivityFeed(
  submissions: RawSubmission[],
  limit: number = 4,
): ActivityItem[] {
  return submissions.slice(0, limit).map((s) => ({
    id: String(s.id),
    who: s.student?.name ?? "匿名同学",
    action: (s.status === "graded" ? "graded" : "submitted") as "graded" | "submitted",
    taskName: s.task?.taskName ?? "任务",
    taskType: (s.taskType ?? "subjective") as TeacherTaskType,
    time: s.gradedAt || s.submittedAt,
    score:
      s.status === "graded" && s.score != null ? Number(s.score) : null,
    maxScore:
      s.status === "graded" && s.maxScore != null ? Number(s.maxScore) : null,
  }));
}

// ============================================
// Class performance (per-class aggregate + 8-week trend)
// ============================================

export interface ClassPerformanceRow {
  classId: string;
  className: string;
  avgScore: number;
  studentCount: number;
}

export function buildClassPerformance(
  taskInstances: RawTaskInstance[],
): ClassPerformanceRow[] {
  const acc = new Map<
    string,
    { className: string; scoreSum: number; scoreCount: number; studentMax: number }
  >();

  for (const ti of taskInstances) {
    const classId = ti.class?.id ? String(ti.class.id) : null;
    const className = ti.class?.name ?? "";
    if (!classId) continue;
    const avg = ti.analytics?.avgScore;
    const studentCount = Number(ti.class?._count?.students ?? 0);
    const bucket = acc.get(classId) ?? {
      className,
      scoreSum: 0,
      scoreCount: 0,
      studentMax: 0,
    };
    if (avg != null) {
      const n = Number(avg);
      if (Number.isFinite(n)) {
        bucket.scoreSum += n;
        bucket.scoreCount += 1;
      }
    }
    if (studentCount > bucket.studentMax) bucket.studentMax = studentCount;
    bucket.className = bucket.className || className;
    acc.set(classId, bucket);
  }

  const rows: ClassPerformanceRow[] = [];
  for (const [classId, b] of acc) {
    if (b.scoreCount === 0) continue;
    rows.push({
      classId,
      className: b.className || "未命名班级",
      avgScore: Math.round((b.scoreSum / b.scoreCount) * 10) / 10,
      studentCount: b.studentMax,
    });
  }
  rows.sort((a, b) => b.avgScore - a.avgScore);
  return rows;
}

export interface WeeklyTrendPoint {
  weekLabel: string; // "W1" ... "W8"
  weekStart: string; // ISO date
  avgScore: number | null;
  submissionCount: number;
}

// ============================================
// B7 · 课程下班级表现对比
// ============================================

/**
 * 课程下拉的可选项。复用 buildCourseFilterOptions 的输出形态，但保留独立类型避免耦合任务列表的 published 过滤。
 */
export interface PerformanceCourseOption {
  id: string;
  title: string;
}

/**
 * 抽取性能图表的课程下拉选项。
 * 与 buildCourseFilterOptions 不同：
 * - 不限制 status=published（任意状态的课都能 filter，便于教师查看所有课）
 * - 仅包含挂在 taskInstance.course 上、且具备 class 信息的课程（有班级数据才能比较）
 */
export function buildPerformanceCourseOptions(
  taskInstances: RawTaskInstance[],
): PerformanceCourseOption[] {
  const seen = new Map<string, string>();
  for (const ti of taskInstances) {
    const courseId = ti.course?.id ? String(ti.course.id) : null;
    const title = ti.course?.courseTitle;
    const classId = ti.class?.id;
    if (!courseId || !title || !classId) continue;
    if (!seen.has(courseId)) seen.set(courseId, String(title));
  }
  return Array.from(seen.entries())
    .map(([id, title]) => ({ id, title }))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
}

/**
 * 单个班级在某课程下的聚合表现。
 */
export interface CourseClassPerformanceRow {
  classId: string;
  className: string;
  /** 该班级在该课程下所有 instance 的 analytics.avgScore 平均（无则 null） */
  avgScore: number | null;
  /** 该班级在该课程下所有 instance 的 submission 总数 */
  submitCount: number;
  /** 班级人数（取该课程下任一 instance 的 class._count.students 最大值） */
  studentCount: number;
}

/**
 * 构建某课程下各班级的聚合表现。
 * 数据源：taskInstances 已经在 dashboard.service.ts 包含 class.id/name/_count + analytics + _count.submissions。
 *
 * 用于 B7 班级对比：filter 选中具体课程时，每班一行。
 */
export function buildCourseClassPerformance(
  taskInstances: RawTaskInstance[],
  courseId: string,
): CourseClassPerformanceRow[] {
  if (!courseId) return [];
  const acc = new Map<
    string,
    {
      className: string;
      scoreSum: number;
      scoreCount: number;
      submitCount: number;
      studentMax: number;
    }
  >();

  for (const ti of taskInstances) {
    const ciid = ti.course?.id ? String(ti.course.id) : null;
    if (ciid !== courseId) continue;
    const classId = ti.class?.id ? String(ti.class.id) : null;
    if (!classId) continue;
    const className = ti.class?.name ?? "";
    const studentCount = Number(ti.class?._count?.students ?? 0);
    const subs = Number(ti._count?.submissions ?? 0);
    const bucket = acc.get(classId) ?? {
      className,
      scoreSum: 0,
      scoreCount: 0,
      submitCount: 0,
      studentMax: 0,
    };
    const avg = ti.analytics?.avgScore;
    if (avg != null) {
      const n = Number(avg);
      if (Number.isFinite(n)) {
        bucket.scoreSum += n;
        bucket.scoreCount += 1;
      }
    }
    bucket.submitCount += subs;
    if (studentCount > bucket.studentMax) bucket.studentMax = studentCount;
    bucket.className = bucket.className || className;
    acc.set(classId, bucket);
  }

  const rows: CourseClassPerformanceRow[] = [];
  for (const [classId, b] of acc) {
    rows.push({
      classId,
      className: b.className || "未命名班级",
      avgScore:
        b.scoreCount > 0
          ? Math.round((b.scoreSum / b.scoreCount) * 10) / 10
          : null,
      submitCount: b.submitCount,
      studentCount: b.studentMax,
    });
  }
  // 排序：先有均分的（按均分降序），再无均分的（按提交量降序）
  rows.sort((a, b) => {
    if (a.avgScore == null && b.avgScore == null) {
      return b.submitCount - a.submitCount;
    }
    if (a.avgScore == null) return 1;
    if (b.avgScore == null) return -1;
    return b.avgScore - a.avgScore;
  });
  return rows;
}

/**
 * 某课程下、某班级的周趋势点。
 */
export interface CourseClassWeeklyTrendSeries {
  classId: string;
  className: string;
  weeklyData: WeeklyTrendPoint[];
}

/**
 * 构建某课程下各班级的周趋势对比。
 *
 * 数据流：
 * 1. 从 taskInstances 建立 instanceId → { classId, className } 映射（限定该课程）
 * 2. 按 (classId, week) 聚合 submissions
 *
 * 注意：submissions 上不直接挂 classId，依赖 taskInstanceId 反向查 taskInstances 索引。
 */
export function buildCourseClassWeeklyTrend(
  taskInstances: RawTaskInstance[],
  submissions: RawSubmission[],
  courseId: string,
  now: Date = new Date(),
  windowWeeks: number = 8,
): CourseClassWeeklyTrendSeries[] {
  if (!courseId) return [];

  // 1. instanceId → class 索引（限定该课程）
  const classByInstance = new Map<
    string,
    { classId: string; className: string }
  >();
  const classMeta = new Map<string, string>(); // classId → className
  for (const ti of taskInstances) {
    const ciid = ti.course?.id ? String(ti.course.id) : null;
    if (ciid !== courseId) continue;
    const tiId = ti.id ? String(ti.id) : null;
    const classId = ti.class?.id ? String(ti.class.id) : null;
    if (!tiId || !classId) continue;
    const className = ti.class?.name ?? "未命名班级";
    classByInstance.set(tiId, { classId, className });
    if (!classMeta.has(classId)) classMeta.set(classId, className);
  }

  if (classMeta.size === 0) return [];

  // 2. 准备 8 周桶
  const currentWeekStart = startOfWeek(now);
  const weekStarts: Date[] = [];
  for (let i = windowWeeks - 1; i >= 0; i--) {
    const start = new Date(currentWeekStart);
    start.setDate(start.getDate() - i * 7);
    weekStarts.push(start);
  }

  // 3. 按 classId 初始化空桶
  const seriesMap = new Map<
    string,
    { className: string; buckets: { scores: number[]; count: number }[] }
  >();
  for (const [classId, className] of classMeta) {
    seriesMap.set(classId, {
      className,
      buckets: weekStarts.map(() => ({ scores: [], count: 0 })),
    });
  }

  // 4. 分配 submissions 到 (classId, week) 桶
  for (const s of submissions) {
    const tiId = s.taskInstanceId ? String(s.taskInstanceId) : null;
    if (!tiId) continue;
    const meta = classByInstance.get(tiId);
    if (!meta) continue;
    const ts = s.submittedAt ? new Date(s.submittedAt).getTime() : 0;
    if (!ts) continue;
    const series = seriesMap.get(meta.classId);
    if (!series) continue;
    for (let i = 0; i < weekStarts.length; i++) {
      const start = weekStarts[i].getTime();
      const end = start + 7 * 24 * 3_600_000;
      if (ts >= start && ts < end) {
        series.buckets[i].count += 1;
        const norm = s.status === "graded" ? scorePercent(s.score, s.maxScore) : null;
        if (norm !== null) series.buckets[i].scores.push(norm);
        break;
      }
    }
  }

  // 5. 转换为 WeeklyTrendPoint 序列
  const out: CourseClassWeeklyTrendSeries[] = [];
  for (const [classId, { className, buckets }] of seriesMap) {
    const weeklyData: WeeklyTrendPoint[] = buckets.map((b, i) => ({
      weekLabel: `W${i + 1}`,
      weekStart: weekStarts[i].toISOString(),
      avgScore:
        b.scores.length > 0
          ? Math.round(
              (b.scores.reduce((a, v) => a + v, 0) / b.scores.length) * 10,
            ) / 10
          : null,
      submissionCount: b.count,
    }));
    out.push({ classId, className, weeklyData });
  }

  // 排序：班级名升序（稳定，便于颜色分配一致）
  out.sort((a, b) => a.className.localeCompare(b.className, "zh-CN"));
  return out;
}

export function buildWeeklyTrend(
  submissions: RawSubmission[],
  now: Date = new Date(),
  windowWeeks: number = 8,
): WeeklyTrendPoint[] {
  const currentWeekStart = startOfWeek(now);
  const buckets: { start: Date; scores: number[]; count: number }[] = [];
  for (let i = windowWeeks - 1; i >= 0; i--) {
    const start = new Date(currentWeekStart);
    start.setDate(start.getDate() - i * 7);
    buckets.push({ start, scores: [], count: 0 });
  }

  for (const s of submissions) {
    const ts = s.submittedAt ? new Date(s.submittedAt).getTime() : 0;
    if (!ts) continue;
    for (let i = 0; i < buckets.length; i++) {
      const start = buckets[i].start.getTime();
      const end = start + 7 * 24 * 3_600_000;
      if (ts >= start && ts < end) {
        buckets[i].count += 1;
        const norm = s.status === "graded" ? scorePercent(s.score, s.maxScore) : null;
        if (norm !== null) buckets[i].scores.push(norm);
        break;
      }
    }
  }

  return buckets.map((b, i) => ({
    weekLabel: `W${i + 1}`,
    weekStart: b.start.toISOString(),
    avgScore:
      b.scores.length > 0
        ? Math.round((b.scores.reduce((a, v) => a + v, 0) / b.scores.length) * 10) / 10
        : null,
    submissionCount: b.count,
  }));
}

// ============================================
// Helpers
// ============================================

export function startOfWeek(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const dayOfWeek = (d.getDay() + 6) % 7; // Mon=0
  d.setDate(d.getDate() - dayOfWeek);
  return d;
}

export function buildDateLine(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const jsDay = now.getDay();
  const idx = jsDay === 0 ? 6 : jsDay - 1;
  return `${y} 年 ${m} 月 ${d} 日 · ${labels[idx]}`;
}
