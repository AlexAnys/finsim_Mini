import { isHandedIn } from "@/lib/utils/student-task-action";
import type { ChapterStatus } from "@/components/course-detail/chapter-nav";
import type {
  SectionState,
  SectionTimelineSlot,
  SectionContentBlock,
  SectionTimelineTask,
} from "@/components/course-detail/section-timeline";
import type {
  ContentBlockRowKind,
} from "@/components/course-detail/content-block-row";
import type {
  TaskRowStatus,
  TaskRowType,
} from "@/components/course-detail/section-task-row";
import { findLink } from "@/lib/utils/find-link";

const TASK_TYPES: readonly TaskRowType[] = ["simulation", "quiz", "subjective"];
const BLOCK_KINDS: readonly ContentBlockRowKind[] = [
  "markdown",
  "resource",
  "simulation_config",
  "quiz",
  "subjective",
  "custom",
];

export interface RawContentBlock {
  id: string;
  blockType: string;
  slot: string;
  order: number;
  data?: Record<string, unknown> | null;
}

export interface RawTaskInstance {
  id: string;
  title?: string | null;
  taskName?: string | null;
  taskType: string;
  status: string;
  dueAt: string;
  slot: string | null;
  attemptsAllowed?: number | null;
}

export interface RawSection {
  id: string;
  title: string;
  order: number;
  contentBlocks: RawContentBlock[];
  taskInstances: RawTaskInstance[];
}

export interface RawChapter {
  id: string;
  title: string;
  order: number;
  sections: RawSection[];
}

export interface DashboardTaskState {
  id: string;
  studentStatus: string;
  canSubmit: boolean;
  latestScore?: number | null;
  latestMaxScore?: number | null;
  latestSubmissionId?: string | null;
}

function normalizeBlockKind(raw: string): ContentBlockRowKind {
  return (BLOCK_KINDS as readonly string[]).includes(raw)
    ? (raw as ContentBlockRowKind)
    : "custom";
}

function normalizeTaskType(raw: string): TaskRowType {
  return (TASK_TYPES as readonly string[]).includes(raw)
    ? (raw as TaskRowType)
    : "subjective";
}

function normalizeSlot(raw: string | null | undefined): SectionTimelineSlot {
  if (raw === "pre" || raw === "in" || raw === "post") return raw;
  return "post";
}

export function formatDueLabel(
  dueAtIso: string,
  now: Date = new Date(),
): string {
  const due = new Date(dueAtIso);
  const msDiff = due.getTime() - now.getTime();
  if (msDiff < 0) return "已过期";
  const hoursDiff = msDiff / (1000 * 60 * 60);
  if (hoursDiff <= 24) {
    const sameDay = due.toDateString() === now.toDateString();
    const hh = String(due.getHours()).padStart(2, "0");
    const mm = String(due.getMinutes()).padStart(2, "0");
    return sameDay ? `今晚 ${hh}:${mm}` : `明天 ${hh}:${mm}`;
  }
  const daysDiff = Math.ceil(hoursDiff / 24);
  if (daysDiff <= 7) return `${daysDiff} 天后`;
  return due.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

export function transformSectionTasks(
  rawTasks: RawTaskInstance[],
  studentStateById: Map<string, DashboardTaskState>,
  now: Date = new Date(),
): SectionTimelineTask[] {
  const published = rawTasks.filter((t) => t.status === "published");
  return published.map((t) => {
    const state = studentStateById.get(t.id);
    const studentStatus = (state?.studentStatus ?? "todo") as TaskRowStatus;
    const score = state?.latestScore;
    const maxScore = state?.latestMaxScore;
    const scoreLabel =
      studentStatus === "graded" && score != null && maxScore != null
        ? `${score}/${maxScore}`
        : null;
    const dueLabel = studentStatus === "todo" ? formatDueLabel(t.dueAt, now) : null;

    return {
      id: t.id,
      type: normalizeTaskType(t.taskType),
      title: t.taskName ?? t.title ?? "未命名任务",
      status: studentStatus,
      dueLabel,
      scoreLabel,
      canSubmit: state?.canSubmit ?? false,
      latestSubmissionId: state?.latestSubmissionId ?? null,
      dueAt: t.dueAt,
      slot: normalizeSlot(t.slot),
    };
  });
}

function blockTitle(b: RawContentBlock): string {
  const d = b.data ?? {};
  if (typeof d.title === "string" && d.title.trim()) return d.title.trim();
  if (typeof d.label === "string" && d.label.trim()) return d.label.trim();
  if (typeof d.name === "string" && d.name.trim()) return d.name.trim();
  const labels: Record<ContentBlockRowKind, string> = {
    markdown: "讲义",
    resource: "学习资源",
    simulation_config: "模拟配置",
    quiz: "测验题",
    subjective: "主观题",
    custom: "自定义内容",
  };
  return labels[normalizeBlockKind(b.blockType)];
}

function blockMeta(b: RawContentBlock, link: BlockLink): string | null {
  const d = b.data ?? {};
  if (typeof d.duration === "string") return d.duration;
  if (typeof d.duration === "number") return `${d.duration} 分钟`;
  if (link.href) return "链接";
  return null;
}

/** href 是学生点开的地址，note 是地址以外的字（提取码等） */
type BlockLink = { href?: string; note?: string };

/** 只有讲义和资源是给学生看的；其他类型里可能是老师写给自己看的备注，链接和文字都不显示 */
function isForStudents(b: RawContentBlock): boolean {
  return b.blockType === "markdown" || b.blockType === "resource";
}

/** 网址前面「链接：」「下载地址：」这样的标签，网址拿掉后就不用留了 */
const LINK_LABEL = /(^|[\s，。；,;])(百度网盘|网盘|下载|课件|分享|链接)?(链接|网址|地址)\s{0,3}[:：]?$/;

/**
 * 老师填的链接。从网盘整段粘过来的（「链接: https://… 提取码: 1234」）取出网址，
 * 剩下的字一起给学生看，不然没有提取码打不开。
 */
function blockLink(b: RawContentBlock): BlockLink {
  const text = isForStudents(b) && typeof b.data?.url === "string" ? b.data.url.trim() : "";
  if (!text) return {};
  const link = findLink(text);
  if (!link) return { note: text };
  let before = text.slice(0, link.start).trimEnd();
  let after = text.slice(link.end).trimStart();
  // 正好包着网址的一对括号或引号：（https://…）
  if (/[（(\[【<《“"'‘]$/.test(before) && /^[）)\]】>》”"'’]/.test(after)) {
    before = before.slice(0, -1).trimEnd();
    after = after.slice(1);
  }
  const note = `${before.replace(LINK_LABEL, "")} ${after.replace(/^[\s，。、；：！？,.;:!?…—-]+/, "")}`.trim();
  // 只剩标点就不用显示了
  return /[\p{L}\p{N}]/u.test(note) ? { href: link.href, note } : { href: link.href };
}

/** 讲义正文、资源说明：学生点开能看到 */
function blockBody(b: RawContentBlock, link: BlockLink): string | null {
  if (!isForStudents(b)) return null;
  const value = b.blockType === "markdown" ? b.data?.content : b.data?.description;
  const parts = [value, link.note].filter((part): part is string => typeof part === "string" && !!part.trim());
  return parts.length ? parts.map((part) => part.trim()).join("\n\n") : null;
}

export function transformSectionBlocks(
  rawBlocks: RawContentBlock[],
): SectionContentBlock[] {
  return rawBlocks.map((b) => {
    const link = blockLink(b);
    return {
      id: b.id,
      kind: normalizeBlockKind(b.blockType),
      slot: normalizeSlot(b.slot),
      title: blockTitle(b),
      meta: blockMeta(b, link),
      href: link.href,
      body: blockBody(b, link),
    };
  });
}

export interface SectionAggregate {
  id: string;
  number: string;
  title: string;
  state: SectionState;
  taskCount: number;
  completedTaskCount: number;
  hasGraded: boolean;
  firstGradedScore: { score: number; maxScore: number } | null;
}

export function computeSectionState(
  chapterOrder: number,
  section: RawSection,
  studentStateById: Map<string, DashboardTaskState>,
  semesterStart: Date | null,
  now: Date = new Date(),
): SectionAggregate {
  const published = section.taskInstances.filter((t) => t.status === "published");
  const taskCount = published.length;
  const completedTaskCount = published.filter((t) => isHandedIn(studentStateById.get(t.id)?.studentStatus)).length;

  const graded = published.flatMap((t) => {
    const st = studentStateById.get(t.id);
    if (
      st?.studentStatus === "graded" &&
      st.latestScore != null &&
      st.latestMaxScore != null
    ) {
      return [{ score: Number(st.latestScore), maxScore: Number(st.latestMaxScore) }];
    }
    return [];
  });
  const firstGradedScore = graded[0] ?? null;

  let state: SectionState;
  if (taskCount > 0 && completedTaskCount === taskCount) {
    state = "done";
  } else if (completedTaskCount > 0) {
    state = "active";
  } else {
    // Heuristic lock: any section belonging to a chapter far ahead with no ready tasks
    // — fall back to "upcoming" instead of "locked" unless every published task has
    //   a future dueAt beyond the current week.
    const anyUpcoming = published.some((t) => {
      const due = new Date(t.dueAt);
      return due.getTime() - now.getTime() > 0;
    });
    if (taskCount === 0) {
      // 开学前老师先放了讲义或链接的，学生现在就能打开，不能写「未解锁」
      const canOpen = transformSectionBlocks(section.contentBlocks).some((b) => b.href || b.body);
      state = semesterStart && now < semesterStart && !canOpen ? "locked" : "upcoming";
    } else if (anyUpcoming) {
      state = "upcoming";
    } else {
      state = "upcoming";
    }
  }

  return {
    id: section.id,
    number: `${chapterOrder + 1}.${section.order + 1}`,
    title: section.title,
    state,
    taskCount,
    completedTaskCount,
    hasGraded: graded.length > 0,
    firstGradedScore,
  };
}

export function computeSectionStatusLine(agg: SectionAggregate): string {
  if (agg.state === "locked") return "暂未解锁";
  if (agg.state === "done") {
    if (agg.firstGradedScore) {
      return `已完成 · 得分 ${agg.firstGradedScore.score}/${agg.firstGradedScore.maxScore}`;
    }
    return "已完成";
  }
  if (agg.state === "active") {
    const pending = agg.taskCount - agg.completedTaskCount;
    if (pending > 0) return `本节进行中 · ${pending} 项未完成`;
    return "本节进行中";
  }
  if (agg.taskCount === 0) return "暂无任务";
  return `${agg.taskCount} 项任务`;
}

export function computeChapterStatus(
  sections: SectionAggregate[],
): ChapterStatus {
  // 只放讲义、没有任务的小节不参与“完成”判断，否则整章永远完成不了（审计 4-5）
  const withTasks = sections.filter((s) => s.taskCount > 0);
  if (withTasks.length === 0) return "upcoming";
  if (withTasks.every((s) => s.state === "done")) return "done";
  if (sections.some((s) => s.state === "active" || s.state === "done")) {
    return "active";
  }
  return "upcoming";
}
