"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Loader2, BookOpen, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  CourseHero,
  COURSE_TABS,
  type CourseDetailTabKey,
} from "@/components/course-detail/course-hero";
import {
  ChapterNav,
  type ChapterNavItem,
} from "@/components/course-detail/chapter-nav";
import {
  SectionTimeline,
  type SectionTimelineData,
} from "@/components/course-detail/section-timeline";
import {
  TeacherCard,
  MasterySection,
  type MasteryItem,
} from "@/components/course-detail/right-sidebar";
import { CourseTasksTab } from "@/components/course-detail/course-tasks-tab";
import { CourseGradesTab } from "@/components/course-detail/course-grades-tab";
import { CourseAnnouncementsTab } from "@/components/course-detail/course-announcements-tab";
import { taskAction, type TaskItem } from "@/components/student/task-row";
import { studentProgress } from "@/lib/utils/student-task-action";
import { joinSubmissions, type GradeRow } from "@/lib/utils/grades-transforms";
import { fetchAllMySubmissions } from "@/lib/utils/my-submissions";
import { buildClassNames } from "@/lib/utils/teacher-courses-transforms";
import {
  computeChapterStatus,
  computeSectionState,
  computeSectionStatusLine,
  transformSectionBlocks,
  transformSectionTasks,
  type DashboardTaskState,
  type RawChapter,
} from "@/lib/utils/course-detail-transform";
import { useFeatureOpen } from "@/lib/usage/track-client";
import type { CatalogKey } from "@/lib/features/catalog";
import { LoadError } from "@/components/states/load-error";
import { errorText } from "@/lib/utils/error-text";

interface CourseDetailApi {
  id: string;
  courseTitle: string;
  courseCode: string | null;
  description: string | null;
  semesterStartDate: string | null;
  creator?: { name: string | null } | null;
  class: { id: string; name: string };
  classes?: Array<{ id: string; class: { id: string; name: string } }>;
  chapters: RawChapter[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface DashboardSummary {
  tasks: Array<Record<string, any>>;
  gradeStats?: {
    byCourse: Record<string, { releasedCount: number; avgPercent: number | null }>;
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// 标签来自功能目录（COURSE_TABS）。「内容」有自己的地址，打开页面时自动记；其余标签打开时各记一次
const TAB_KEYS: CourseDetailTabKey[] = COURSE_TABS.map((t) => t.tab);
const tabFeature = (tab: CourseDetailTabKey): CatalogKey | false =>
  COURSE_TABS.find((t) => t.tab === tab && t.inPage)?.key ?? false;

export default function StudentCourseDetailPage() {
  const params = useParams();
  const courseId = params.id as string;
  // 仪表盘公告等入口可以带 ?tab=announcements 直接打开对应标签
  const requestedTab = useSearchParams().get("tab") as CourseDetailTabKey | null;

  const [course, setCourse] = useState<CourseDetailApi | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<CourseDetailTabKey>(
    requestedTab && TAB_KEYS.includes(requestedTab) ? requestedTab : "content",
  );
  useFeatureOpen(tabFeature(activeTab));
  const [gradeRows, setGradeRows] = useState<GradeRow[]>([]);
  const [gradesError, setGradesError] = useState<string | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);

  useEffect(() => {
    let aborted = false;
    async function fetchAll() {
      try {
        const submissionsPromise = fetchAllMySubmissions().then(
          (items) => ({ items, error: null as string | null }),
          (err: unknown) => ({ items: [], error: errorText(err, "成绩加载失败") }),
        );
        const [courseRes, dashRes] = await Promise.all([
          fetch(`/api/lms/courses/${courseId}`),
          fetch("/api/lms/dashboard/summary"),
        ]);
        const [courseJson, dashJson, submissions] = await Promise.all([
          courseRes.json(),
          dashRes.json(),
          submissionsPromise,
        ]);
        if (aborted) return;
        if (!courseJson.success) {
          setError(courseJson.error?.message || "加载失败");
          return;
        }
        setCourse(courseJson.data);
        if (dashJson.success) {
          setDashboard(dashJson.data);
          // 这门课的提交：按任务所属课程筛（课程「成绩」标签）
          const rows = joinSubmissions(submissions.items, dashJson.data.tasks ?? []);
          setGradeRows(rows.filter((r) => r.courseId === courseId));
        }
        setGradesError(submissions.error);
      } catch {
        if (!aborted) setError("网络错误，请稍后重试");
      } finally {
        if (!aborted) setLoading(false);
      }
    }
    fetchAll();
    return () => {
      aborted = true;
    };
  }, [courseId]);

  const studentStateById = useMemo(() => {
    const m = new Map<string, DashboardTaskState>();
    const tasks = dashboard?.tasks ?? [];
    for (const t of tasks) {
      m.set(t.id, {
        id: t.id,
        studentStatus: t.studentStatus ?? "todo",
        canSubmit: Boolean(t.canSubmit),
        latestScore: t.latestScore ?? null,
        latestMaxScore: t.latestMaxScore ?? null,
        latestSubmissionId: t.latestSubmissionId ?? null,
      });
    }
    return m;
  }, [dashboard]);

  const chapterAggregates = useMemo(() => {
    if (!course) return [];
    const semesterStart = course.semesterStartDate
      ? new Date(course.semesterStartDate)
      : null;
    return course.chapters.map((ch) => {
      const sections = ch.sections.map((sec) =>
        computeSectionState(ch.order, sec, studentStateById, semesterStart),
      );
      return {
        id: ch.id,
        order: ch.order,
        title: ch.title,
        sections,
        status: computeChapterStatus(sections),
      };
    });
  }, [course, studentStateById]);

  useEffect(() => {
    if (activeChapterId || chapterAggregates.length === 0) return;
    const firstActive = chapterAggregates.find((c) => c.status === "active");
    const fallback = chapterAggregates[0];
    const chosen = firstActive ?? fallback;
    if (chosen) setActiveChapterId(chosen.id);
  }, [chapterAggregates, activeChapterId]);

  const chapterNavItems = useMemo<ChapterNavItem[]>(
    () =>
      chapterAggregates.map((c) => ({
        id: c.id,
        number: c.order + 1,
        title: c.title,
        status: c.status,
      })),
    [chapterAggregates],
  );

  const activeChapter = useMemo(() => {
    if (!course || !activeChapterId) return null;
    return course.chapters.find((c) => c.id === activeChapterId) ?? null;
  }, [course, activeChapterId]);

  const activeChapterAggregate = useMemo(
    () => chapterAggregates.find((c) => c.id === activeChapterId) ?? null,
    [chapterAggregates, activeChapterId],
  );

  const activeSections = useMemo<SectionTimelineData[]>(() => {
    if (!activeChapter || !activeChapterAggregate) return [];
    return activeChapter.sections.map((sec) => {
      const agg = activeChapterAggregate.sections.find(
        (s) => s.id === sec.id,
      )!;
      const blocks = transformSectionBlocks(sec.contentBlocks);
      const tasks = transformSectionTasks(sec.taskInstances, studentStateById);
      return {
        id: sec.id,
        number: agg.number,
        title: sec.title,
        state: agg.state,
        blocks,
        tasks,
        statusLine: computeSectionStatusLine(agg),
      };
    });
  }, [activeChapter, activeChapterAggregate, studentStateById]);

  const courseMetrics = useMemo(() => {
    // 进度和「已完成 X / Y 项任务」同一口径：按任务数（审计 4-5）；和「我的课程」卡片用同一个算法和同一批任务，
    // 含还在批改的、已结束但交过的，两页才对得上
    const { total: totalTasks, done: completedTasks, percent: progressPct } = studentProgress(
      (dashboard?.tasks ?? []).filter((t) => (t.course?.id ?? t.courseId) === courseId),
    );
    // 均分算这门课全部已公布提交，与「我的成绩」同一算法（审计 4-9）
    const stats = dashboard?.gradeStats?.byCourse?.[courseId];

    return {
      totalTasks,
      completedTasks,
      pendingTasks: totalTasks - completedTasks,
      progressPct,
      releasedCount: stats?.releasedCount ?? 0,
      avgScore: stats && stats.releasedCount > 0 ? stats.avgPercent : null,
    };
  }, [dashboard, courseId]);

  // 这门课里我能看到的任务（任务标签、「继续上次」）
  const courseTasks = useMemo<TaskItem[]>(
    () =>
      ((dashboard?.tasks ?? []) as TaskItem[]).filter(
        (t) => t.course?.id === courseId,
      ),
    [dashboard, courseId],
  );

  // 「继续上次」：这门课还能做、最早截止的任务；没过期的优先（审计 1-4）
  const nextTask = useMemo(() => {
    const open = courseTasks.filter(
      (t) =>
        t.status === "published" &&
        t.canSubmit &&
        (t.studentStatus === "todo" || t.studentStatus === "overdue"),
    );
    const due = (t: TaskItem) => (t.dueAt ? new Date(t.dueAt).getTime() : Infinity);
    open.sort(
      (a, b) =>
        Number(a.studentStatus === "overdue") - Number(b.studentStatus === "overdue") ||
        due(a) - due(b),
    );
    return open[0] ?? null;
  }, [courseTasks]);

  const masteryItems = useMemo<MasteryItem[]>(() => {
    if (!activeChapterAggregate) return [];
    return activeChapterAggregate.sections.map((s) => {
      let pct = 0;
      if (s.taskCount > 0) {
        pct = Math.round((s.completedTaskCount / s.taskCount) * 100);
      }
      return {
        id: s.id,
        name: s.title,
        pct,
        locked: s.state === "locked",
        noTasks: s.taskCount === 0,
      };
    });
  }, [activeChapterAggregate]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-ink-5" />
        <span className="ml-2 text-sm text-ink-4">加载中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <LoadError message={error} back={{ href: "/courses", label: "回到我的课程" }} />
    );
  }

  if (!course) return null;

  const teacherName = course.creator?.name?.trim() || null;
  const className = buildClassNames(course).join(" / ") || null;

  return (
    <div className="flex flex-col gap-0">
      <CourseHero
        courseTitle={course.courseTitle}
        courseCode={course.courseCode}
        description={course.description}
        teacherName={teacherName}
        className={className}
        progressPct={courseMetrics.progressPct}
        completedTasks={courseMetrics.completedTasks}
        totalTasks={courseMetrics.totalTasks}
        avgScore={courseMetrics.avgScore}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        taskBadgeCount={courseMetrics.pendingTasks}
      />

      {activeTab === "tasks" ? (
        <CourseTasksTab tasks={courseTasks} />
      ) : activeTab === "grades" ? (
        <CourseGradesTab
          rows={gradeRows}
          releasedCount={courseMetrics.releasedCount}
          avgPercent={courseMetrics.avgScore}
          error={gradesError}
        />
      ) : activeTab === "announcements" ? (
        <CourseAnnouncementsTab courseId={courseId} />
      ) : course.chapters.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16">
          <BookOpen className="size-12 text-ink-5" />
          <p className="text-sm text-ink-4">暂无课程内容</p>
        </div>
      ) : (
        <div className="mt-7 grid gap-7 md:grid-cols-[12rem_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_280px]">
          <ChapterNav
            items={chapterNavItems}
            activeId={activeChapterId}
            onSelect={setActiveChapterId}
          />

          <div className="min-w-0 space-y-4">
            {activeChapterAggregate && (
              <header className="mb-4 flex flex-col gap-3 md:flex-row md:flex-wrap md:items-end md:justify-between">
                <div className="min-w-0 wrap-anywhere">
                  <div className="mb-1 text-xs font-semibold uppercase tracking-[0.15em] text-ink-4">
                    第 {activeChapterAggregate.order + 1} 章 · 本章内容
                  </div>
                  <h2 className="text-[22px] font-semibold tracking-[-0.01em] text-ink">
                    {activeChapterAggregate.title}
                  </h2>
                  <p className="mt-1 text-[13px] text-ink-3">
                    {activeChapterAggregate.sections.length} 节 ·{" "}
                    {activeChapterAggregate.sections.reduce(
                      (acc, s) => acc + s.taskCount,
                      0,
                    )}{" "}
                    项任务
                  </p>
                </div>
                {nextTask && (
                  <Button variant="secondary" size="sm" asChild>
                    <Link href={taskAction(nextTask).href}>
                      <Play className="size-[11px]" />
                      继续上次
                    </Link>
                  </Button>
                )}
              </header>
            )}

            {activeSections.length === 0 ? (
              <p className="text-sm text-ink-4">本章暂无小节内容。</p>
            ) : (
              activeSections.map((sec) => (
                <SectionTimeline key={sec.id} data={sec} />
              ))
            )}
          </div>

          <aside className="grid content-start items-start gap-4 md:max-xl:col-span-2 md:max-xl:grid-cols-2">
            <TeacherCard name={teacherName} titleLine="任课教师" />
            <section className="min-w-0">
              <MasterySection items={masteryItems} />
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
