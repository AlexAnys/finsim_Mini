"use client";
import { DeletedSubmissions } from "@/components/instance-detail/deleted-submissions";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  Loader2,
  MessageSquare,
  Reply,
  Send,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import {
  InstanceHeader,
  type InstanceHeaderData,
} from "@/components/instance-detail/instance-header";
import {
  InstanceTabsNav,
  INSTANCE_TABS,
  type InstanceTabKey,
} from "@/components/instance-detail/tabs-nav";
import { OverviewTab } from "@/components/instance-detail/overview-tab";
import { overviewStats, type OverviewStats } from "@/components/instance-detail/overview-utils";
import { gradesCsv } from "@/components/instance-detail/grades-csv";
import { SubmissionsTab, type SubmissionsView } from "@/components/instance-detail/submissions-tab";
import { ProgressSummaryPanel } from "@/components/instance-detail/progress-summary";
import {
  RELEASE_BATCH_LIMIT,
  groupSubmissions,
  summarizeProgress,
  type ProgressGroupKey,
} from "@/components/instance-detail/progress-groups";
import { GradingDrawer } from "@/components/instance-detail/grading-drawer";
import { InsightsTab } from "@/components/instance-detail/insights-tab";
import { AnalyticsTab } from "@/components/instance-detail/analytics-tab";
import {
  ReleaseConfigCard,
  type ReleaseMode,
} from "@/components/instance-detail/release-config-card";
import { SnapshotEditSheet } from "@/components/instance-detail/snapshot-edit-sheet";
import {
  normalizeSubmission,
  type NormalizedSubmission,
} from "@/components/instance-detail/submissions-utils";
import { ContextSourcesPanel } from "@/components/course/context-sources-panel";
import { TaskConfigSummary } from "@/components/teacher/task-config-summary";
import { latePenaltyOf } from "@/components/instance-detail/grading-form";
import { DueDateDialog } from "@/components/instance-detail/due-date-dialog";
import { StudyBuddyMini } from "@/components/instance-detail/study-buddy-mini";
import { taskTotalPoints } from "@/lib/utils/task-points";
import { resolveTaskForRunner } from "@/lib/utils/task-snapshot";
import { fetchAllSubmissionPages } from "@/lib/utils/my-submissions";
import { useFeatureOpen } from "@/lib/usage/track-client";
import type { CatalogKey } from "@/lib/features/catalog";
import { LoadError } from "@/components/states/load-error";

// 功能目录：总览算「已发布任务详情」（按地址自动记），其余标签各算一个功能
const TAB_FEATURE: Record<InstanceTabKey, CatalogKey | false> = {
  overview: false,
  submissions: "grading",
  contexts: "task_contexts",
  insights: "task_ai_insights",
  analytics: "task_analytics",
};

interface InstanceDetail {
  id: string;
  title: string;
  description: string | null;
  taskType: string;
  status: string;
  dueAt: string;
  publishedAt: string | null;
  publishAt: string | null;
  attemptsAllowed: number | null;
  createdAt: string;
  slot?: string | null;
  // PR-SIM-1b · D1 公布模式（top-level scalar，schema 已就位）
  releaseMode?: ReleaseMode | null;
  autoReleaseAt?: string | null;
  /** 按分组布置时非空 */
  groupIds?: string[];
  task: {
    id: string;
    taskName: string;
    taskType: string;
    scoringCriteria?: Array<{ id: string; name: string; maxPoints: number }>;
    quizQuestions?: Array<{ points: number }>;
  };
  taskSnapshot?: Record<string, unknown> | null;
  class: { id: string; name: string };
  course?: { id: string; courseTitle: string } | null;
  chapter?: { id: string; title: string } | null;
  section?: { id: string; title: string } | null;
  _count?: { submissions: number };
}

interface SubmissionsResponse {
  items: Array<Parameters<typeof normalizeSubmission>[0]>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface PostAuthor {
  id: string;
  name: string;
  role: string;
}

interface DiscussionPost {
  id: string;
  content: string;
  createdAt: string;
  author: PostAuthor;
  replies: Array<{
    id: string;
    content: string;
    createdAt: string;
    author: PostAuthor;
  }>;
}

interface ClassMember {
  id: string;
  name: string;
}

const roleLabels: Record<string, string> = {
  teacher: "教师",
  admin: "管理员",
  student: "学生",
};

const MEMBERS_PAGE_SIZE = 200; // 成员接口每页最多 200 名
const MAX_MEMBER_PAGES = 50;

// 均分、分布和名单要按整个任务算：提交接口每页最多 100 份，所以翻到最后一页。
async function loadAllSubmissions(instanceId: string): Promise<SubmissionsResponse> {
  const items = await fetchAllSubmissionPages<SubmissionsResponse["items"][number]>(
    `taskInstanceId=${encodeURIComponent(instanceId)}`
  );
  return { items, total: items.length, page: 1, pageSize: items.length, totalPages: 1 };
}

// 取不全时返回 null，调用方就不报「还有几人没交」这类人数。
async function loadAllClassMembers(classId: string): Promise<ClassMember[] | null> {
  const members: ClassMember[] = [];
  for (let page = 1; page <= MAX_MEMBER_PAGES; page++) {
    const res = await fetch(`/api/lms/classes/${classId}/members?take=${MEMBERS_PAGE_SIZE}&page=${page}`);
    const json = await res.json();
    if (!json.success || !Array.isArray(json.data)) return null;
    members.push(...json.data);
    if (json.data.length < MEMBERS_PAGE_SIZE) return members;
  }
  return null;
}

export default function InstanceDetailPage() {
  const params = useParams();
  const router = useRouter();
  const instanceId = params.id as string;

  const [instance, setInstance] = useState<InstanceDetail | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionsResponse | null>(null);
  // 提交列表没加载出来：不显示份数、不推算谁没交，给重试
  const [submissionsError, setSubmissionsError] = useState(false);
  const [classMembers, setClassMembers] = useState<ClassMember[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  // 旧「教学洞察」链接和其他入口用 ?tab=analytics 直接打开对应标签
  const requestedTab = useSearchParams().get("tab");
  const [tab, setTab] = useState<InstanceTabKey>(
    INSTANCE_TABS.includes(requestedTab as InstanceTabKey) ? (requestedTab as InstanceTabKey) : "overview",
  );
  useFeatureOpen(TAB_FEATURE[tab]);
  const [dueOpen, setDueOpen] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<
    null | "close" | "delete"
  >(null);

  // PR-SIM-1b · D1 公布相关 UI state
  const [releaseConfigSaving, setReleaseConfigSaving] = useState(false);
  const [releasingSubmissionId, setReleasingSubmissionId] = useState<string | null>(null);
  const [retryingSubmissionId, setRetryingSubmissionId] = useState<string | null>(null);
  const [bulkReleasing, setBulkReleasing] = useState(false);
  // TEACH-B 提交列表默认按处理进度分组；窄屏当前看哪一组
  const [submissionsView, setSubmissionsView] = useState<SubmissionsView>("groups");
  const [boardGroup, setBoardGroup] = useState<ProgressGroupKey | null>(null);

  // Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null);

  // Unit A1 r1b · 实例配置编辑 Sheet
  const [snapshotSheetOpen, setSnapshotSheetOpen] = useState(false);

  // Discussion state
  const [posts, setPosts] = useState<DiscussionPost[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const [newPostContent, setNewPostContent] = useState("");
  const [postingNew, setPostingNew] = useState(false);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyContent, setReplyContent] = useState("");
  const [postingReply, setPostingReply] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      const [instRes, subData] = await Promise.all([
        fetch(`/api/lms/task-instances/${instanceId}`),
        loadAllSubmissions(instanceId).catch(() => null),
      ]);
      const instJson = await instRes.json();

      if (!instJson.success) {
        setError(instJson.error?.message || "加载失败");
        return;
      }
      setInstance(instJson.data);

      if (subData) {
        setSubmissions(subData);
        setSubmissionsError(false);
      } else {
        setSubmissionsError(true);
      }

      const classId = instJson.data?.class?.id;
      if (classId) {
        try {
          const members = await loadAllClassMembers(classId);
          if (members) setClassMembers(members);
        } catch {
          // silent; fallback handled in computed stats
        }
      }
    } catch {
      setError("网络错误，请稍后重试");
    } finally {
      setLoading(false);
    }
  }, [instanceId]);

  const hasSubmissionsRef = useRef(false);
  useEffect(() => {
    hasSubmissionsRef.current = submissions !== null;
  }, [submissions]);
  const refreshSubmissions = useCallback(async (opts?: { quiet?: boolean }) => {
    try {
      setSubmissions(await loadAllSubmissions(instanceId));
      setSubmissionsError(false);
    } catch {
      // 还没有数据：按加载失败显示、给重试；已有数据时保留原数据，手动操作后的刷新失败才提示（后台轮询不打扰）
      if (!hasSubmissionsRef.current) setSubmissionsError(true);
      else if (!opts?.quiet) toast.error("提交列表刷新失败，显示的可能不是最新状态");
    }
  }, [instanceId]);

  // PR-SIM-1b · D1 PATCH release-config
  const handleSaveReleaseConfig = useCallback(
    async (next: { releaseMode: ReleaseMode; autoReleaseAt: string | null }) => {
      setReleaseConfigSaving(true);
      try {
        const res = await fetch(
          `/api/lms/task-instances/${instanceId}/release-config`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(next),
          }
        );
        const json = await res.json();
        if (!json.success) {
          toast.error(json.error?.message || "保存失败");
          return;
        }
        toast.success("公布设置已保存");
        setInstance((prev) =>
          prev
            ? {
                ...prev,
                releaseMode: next.releaseMode,
                autoReleaseAt: next.autoReleaseAt,
              }
            : prev
        );
      } catch {
        toast.error("网络错误，请稍后重试");
      } finally {
        setReleaseConfigSaving(false);
      }
    },
    [instanceId]
  );

  // 标题、截止时间：改完页面上跟着变；没存上就提示并抛错，编辑框留着
  const saveInstance = useCallback(
    async (patch: { title: string } | { dueAt: string }, done: string) => {
      const json = await fetch(`/api/lms/task-instances/${instanceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }).then((res) => res.json()).catch(() => null);
      if (!json?.success) {
        toast.error(json?.error?.message || "没存上，请稍后重试");
        throw new Error(json?.error?.code || "INSTANCE_SAVE_FAILED");
      }
      setInstance((prev) => (prev ? { ...prev, ...patch } : prev));
      toast.success(done);
    },
    [instanceId]
  );

  // Unit A1 r1b · 打开/关闭 SnapshotEditSheet + 保存后刷新
  const handleSnapshotSaved = useCallback(async () => {
    try {
      const res = await fetch(`/api/lms/task-instances/${instanceId}`);
      const json = await res.json();
      if (json.success) setInstance(json.data);
    } catch {
      // silent; UI 仍可关闭 Sheet
    }
  }, [instanceId]);

  // PR-SIM-1b · D1 单条公布 / 撤回
  const handleReleaseSubmission = useCallback(
    async (submissionId: string, released: boolean) => {
      setReleasingSubmissionId(submissionId);
      try {
        const res = await fetch(`/api/submissions/${submissionId}/release`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ released }),
        });
        const json = await res.json();
        if (!json.success) {
          toast.error(json.error?.message || "操作失败");
          return;
        }
        toast.success(released ? "已公布" : "已撤回公布");
        await refreshSubmissions();
      } catch {
        toast.error("网络错误，请稍后重试");
      } finally {
        setReleasingSubmissionId(null);
      }
    },
    [refreshSubmissions]
  );

  // PR-SIM-1b · D1 批量公布
  const handleBatchRelease = useCallback(
    async (submissionIds: string[]) => {
      if (submissionIds.length === 0) return;
      setBulkReleasing(true);
      const releasedIds: string[] = [];
      try {
        // 接口一次最多 500 份，超过就分批发；服务端写库时再核对资格，份数和名单按实际公布的算
        for (let i = 0; i < submissionIds.length; i += RELEASE_BATCH_LIMIT) {
          const res = await fetch("/api/submissions/batch-release", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ submissionIds: submissionIds.slice(i, i + RELEASE_BATCH_LIMIT), released: true }),
          });
          const json = await res.json();
          if (!json.success) {
            toast.error(json.error?.message || "批量公布失败", {
              description: releasedIds.length > 0 ? `前面已公布 ${releasedIds.length} 份，其余没有公布。` : undefined,
            });
            return;
          }
          const ids: unknown = json.data?.releasedIds;
          if (Array.isArray(ids)) releasedIds.push(...ids.filter((id): id is string => typeof id === "string"));
        }
        // 人数按实际公布的答卷对应的学生账号去重（同名的不同学生分开算，同一学生多份算一人）
        const studentOf = new Map((submissions?.items ?? []).map((it) => [it.id, { id: it.student?.id ?? it.studentId, name: it.student?.name ?? "学生" }]));
        const students = new Map<string, string>();
        for (const id of releasedIds) {
          const s = studentOf.get(id);
          students.set(s?.id ?? `submission:${id}`, s?.name ?? "学生");
        }
        const names = Array.from(students.values());
        const notReleased = submissionIds.length - releasedIds.length;
        const description = [
          names.length > 0 ? `公布给 ${names.length} 名学生：${names.slice(0, 8).join("、")}${names.length > 8 ? " 等" : ""}` : "",
          notReleased > 0 ? `${notReleased} 份在你确认前状态变了（被撤回、已公布、重新进入批改或转为需复核），没有公布` : "",
        ].filter(Boolean).join("；");
        if (releasedIds.length === 0) toast.warning("没有公布任何一份", { description });
        else toast.success(`已公布 ${releasedIds.length} 份`, description ? { description } : undefined);
      } catch {
        toast.error("网络错误，请稍后重试", {
          description: releasedIds.length > 0 ? `前面已公布 ${releasedIds.length} 份。` : undefined,
        });
      } finally {
        setBulkReleasing(false);
        await refreshSubmissions();
      }
    },
    [refreshSubmissions, submissions]
  );

  const fetchPosts = useCallback(async () => {
    setPostsLoading(true);
    try {
      const res = await fetch(`/api/lms/task-posts?taskInstanceId=${instanceId}`);
      const json = await res.json();
      if (json.success) {
        setPosts(json.data || []);
      }
    } catch {
      // silent - discussion is non-critical
    } finally {
      setPostsLoading(false);
    }
  }, [instanceId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    fetchPosts();
  }, [fetchPosts]);

  useEffect(() => {
    const hasInProgress = submissions?.items?.some(
      (submission) => submission.status === "submitted" || submission.status === "grading",
    );
    if (!hasInProgress) return;
    const timer = window.setInterval(() => {
      void refreshSubmissions({ quiet: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [submissions?.items, refreshSubmissions]);

  const handleStatusChange = useCallback(
    async (newStatus: string) => {
      setActionLoading(true);
      try {
        const res = await fetch(`/api/lms/task-instances/${instanceId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: newStatus }),
        });
        const json = await res.json();
        if (!json.success) {
          toast.error(json.error?.message || "操作失败");
          return;
        }
        toast.success(
          newStatus === "published" ? "已发布" : newStatus === "closed" ? "已关闭" : "状态已更新"
        );
        setInstance((prev) => (prev ? { ...prev, status: newStatus } : prev));
      } catch {
        toast.error("网络错误，请稍后重试");
      } finally {
        setActionLoading(false);
      }
    },
    [instanceId]
  );

  const handleCloseConfirmed = useCallback(async () => {
    setConfirmDialog(null);
    setActionLoading(true);
    try {
      const res = await fetch(`/api/lms/task-instances/${instanceId}/close`, {
        method: "POST",
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "关闭失败");
        return;
      }
      toast.success("已关闭");
      setInstance((prev) => (prev ? { ...prev, status: "closed" } : prev));
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setActionLoading(false);
    }
  }, [instanceId]);

  const handleReopen = useCallback(async () => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/lms/task-instances/${instanceId}/reopen`, {
        method: "POST",
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "重新开放失败");
        return;
      }
      toast.success("已重新开放");
      setInstance((prev) => (prev ? { ...prev, status: "published" } : prev));
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setActionLoading(false);
    }
  }, [instanceId]);

  const handleDeleteConfirmed = useCallback(async () => {
    setConfirmDialog(null);
    setActionLoading(true);
    try {
      const res = await fetch(`/api/lms/task-instances/${instanceId}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "删除失败");
        return;
      }
      toast.success("已删除");
      router.push("/teacher/tasks?tab=published");
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setActionLoading(false);
    }
  }, [instanceId, router]);

  const normalizedRows = useMemo<NormalizedSubmission[]>(() => {
    if (!submissions?.items) return [];
    return submissions.items.map(normalizeSubmission);
  }, [submissions]);

  // 按分组布置时本页拿不到准确名单，不列未交的人
  const groupAssigned = (instance?.groupIds?.length ?? 0) > 0;
  const progressMembers = groupAssigned ? null : classMembers;

  const exportGrades = useCallback(() => {
    if (!submissions || submissions.items.length === 0) {
      toast.error("暂无成绩可导出");
      return;
    }

    const blob = new Blob([gradesCsv(submissions.items, progressMembers)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `成绩导出_${instance?.title || instanceId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    // 名单没加载出来，或任务是按分组布置的：表里没有「未提交」的人，要说一声，别当成全班都交了
    if (progressMembers) toast.success("导出成功");
    else toast.success("导出成功", { description: "这份表只有交过的学生，没交的没列出来。" });
  }, [submissions, progressMembers, instance?.title, instanceId]);

  // 催交：给还没交的学生发站内通知（铃铛里能看到），10 分钟内不重复提醒同一个人（体检 1-2）
  const handleRemind = useCallback(async () => {
    try {
      const res = await fetch(`/api/lms/task-instances/${instanceId}/remind`, { method: "POST" });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "催交失败");
        return;
      }
      const { reminded, skippedRecent, missing } = json.data as { reminded: number; skippedRecent: number; missing: number };
      if (missing === 0) toast.info("全班都已提交，不需要催交。");
      else if (reminded === 0) toast.info(`还没交的 ${missing} 名学生 10 分钟内刚提醒过`);
      else
        toast.success(`已提醒 ${reminded} 名还没交的学生`, {
          description: skippedRecent > 0 ? `另有 ${skippedRecent} 人 10 分钟内刚提醒过。` : "学生会在页面右上角的铃铛里看到。",
        });
    } catch {
      toast.error("网络错误，请稍后重试");
    }
  }, [instanceId]);

  const handleStartGrading = useCallback(() => {
    setTab("submissions");
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        const el = document.getElementById("tabpanel-submissions");
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, []);

  const handlePreviewStudent = useCallback(() => {
    if (!instance) return;
    const type = instance.task.taskType;
    const base =
      type === "simulation"
        ? `/sim/${instanceId}?preview=true`
        : `/tasks/${instanceId}?preview=true`;
    router.push(base);
  }, [instance, instanceId, router]);

  const handleOpenGrading = useCallback((submissionId: string) => {
    setActiveSubmissionId(submissionId);
    setDrawerOpen(true);
  }, []);

  const handleRetryGrade = useCallback(
    async (submissionId: string) => {
      setRetryingSubmissionId(submissionId);
      try {
        const res = await fetch(`/api/submissions/${submissionId}/retry-grade`, {
          method: "POST",
        });
        const json = await res.json();
        if (!json.success) {
          toast.error(json.error?.message || "重新批改失败");
          return;
        }
        toast.success("已重新加入批改队列");
        await refreshSubmissions();
      } catch {
        toast.error("网络错误，请稍后重试");
      } finally {
        setRetryingSubmissionId(null);
      }
    },
    [refreshSubmissions],
  );

  // PR-FIX-3 UX2: 批量批改"下一份"队列。教师选 A/C 不应跳到 B（之前行为是按全列表跳）。
  const [bulkQueue, setBulkQueue] = useState<string[]>([]);

  const handleDrawerSaved = useCallback(
    (savedId: string) => {
      toast.success("评分已保存");
      void refreshSubmissions();
      void savedId;
    },
    [refreshSubmissions]
  );

  const handleDrawerNext = useCallback(
    (currentId: string) => {
      // PR-FIX-3 UX2: 优先按 bulkQueue 走（教师选定的 selected ids 队列）；
      // 队列耗尽（或非批量场景）才回退到全列表的 next ungraded。
      // AI 正在后台批改的跳过去，不进入在途的那份（抽屉保存前还会再核对一次）
      const inFlight = new Set(normalizedRows.filter((r) => r.status === "grading").map((r) => r.id));
      if (bulkQueue.length > 0) {
        const idx = bulkQueue.indexOf(currentId);
        const nextId = bulkQueue.slice(idx >= 0 ? idx + 1 : 0).find((id) => !inFlight.has(id));
        if (nextId) {
          setActiveSubmissionId(nextId);
          return;
        }
        // 队列结束 → 清队列 + 关 drawer
        setBulkQueue([]);
        toast.message("批量批改队列已完成");
        setDrawerOpen(false);
        return;
      }
      // 非批量场景：原行为（全列表下一未批改）
      const idx = normalizedRows.findIndex((r) => r.id === currentId);
      const nextRow = normalizedRows
        .slice(idx + 1)
        .find((r) => r.status !== "graded" && !inFlight.has(r.id));
      if (nextRow) {
        setActiveSubmissionId(nextRow.id);
      } else {
        toast.message("已是最后一份待批改");
        setDrawerOpen(false);
      }
    },
    [normalizedRows, bulkQueue]
  );

  const handleBulkGrade = useCallback(
    (picked: string[]) => {
      // AI 正在批改的不排进队列（不重复处理在途的那份）
      const inFlight = new Set(normalizedRows.filter((r) => r.status === "grading").map((r) => r.id));
      const ids = picked.filter((id) => !inFlight.has(id));
      if (ids.length === 0) {
        if (picked.length > 0) toast.message("选中的都在 AI 批改中，批完会自动出分");
        return;
      }
      // PR-FIX-3 UX2: 用教师选定的 ids 顺序作为 queue（保留点选顺序）
      setBulkQueue(ids);
      const first = ids[0];
      handleOpenGrading(first);
      toast.message(`已开始批改 ${ids.length} 份`, {
        description: "保存后会跳到队列中的下一份",
      });
    },
    [handleOpenGrading, normalizedRows]
  );

  async function handleCreatePost() {
    if (!newPostContent.trim()) return;
    setPostingNew(true);
    try {
      const res = await fetch("/api/lms/task-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskInstanceId: instanceId,
          content: newPostContent.trim(),
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "发布失败");
        return;
      }
      toast.success("讨论已发布");
      setNewPostContent("");
      fetchPosts();
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setPostingNew(false);
    }
  }

  async function handleReply(postId: string) {
    if (!replyContent.trim()) return;
    setPostingReply(true);
    try {
      const res = await fetch("/api/lms/task-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskInstanceId: instanceId,
          content: replyContent.trim(),
          replyToPostId: postId,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "回复失败");
        return;
      }
      toast.success("回复成功");
      setReplyContent("");
      setReplyingTo(null);
      fetchPosts();
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setPostingReply(false);
    }
  }

  const stats = useMemo<OverviewStats>(() => {
    // 指派人数：按分组布置时本页拿不到，名单没取全也不知道；不拿全班人数或提交份数顶替
    if (submissionsError) return { assigned: progressMembers?.length ?? null, submitted: null, grading: null, graded: null };
    return overviewStats(normalizedRows, progressMembers);
  }, [normalizedRows, progressMembers, submissionsError]);

  // TEACH-B 顶部处理进度
  const progressSummary = useMemo(
    () => summarizeProgress(normalizedRows, progressMembers),
    [normalizedRows, progressMembers],
  );

  const handleViewGroup = useCallback((key: ProgressGroupKey) => {
    setTab("submissions");
    setSubmissionsView("groups");
    setBoardGroup(key);
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        // 滚到列表顶部（搜索栏和分组都在眼前），窄屏由分段切换显示这一组
        document.getElementById("tabpanel-submissions")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, []);

  const handleReviewAll = useCallback(() => {
    handleViewGroup("review");
    const ids = groupSubmissions(normalizedRows).review.map((r) => r.id);
    handleBulkGrade(ids);
  }, [handleViewGroup, handleBulkGrade, normalizedRows]);

  // 发布时冻结的题目和评分标准优先，与批改用的满分一致
  const totalPoints = useMemo(
    () => (instance ? taskTotalPoints(resolveTaskForRunner({ taskSnapshot: instance.taskSnapshot, task: instance.task }).task) : null),
    [instance],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <LoadError message={error} back={{ href: "/teacher/tasks?tab=published", label: "回到已发布的任务" }} />
    );
  }

  if (!instance) return null;

  const headerData: InstanceHeaderData = {
    id: instance.id,
    title: instance.title,
    taskType: instance.task.taskType,
    status: instance.status,
    dueAt: instance.dueAt,
    assigned: stats.assigned,
    totalPoints,
    course: instance.course
      ? { id: instance.course.id, title: instance.course.courseTitle }
      : null,
    chapter: instance.chapter ? { title: instance.chapter.title } : null,
    section: instance.section ? { title: instance.section.title } : null,
    slot: instance.slot ?? null,
  };

  return (
    <div className="-mx-4 -my-4 min-h-[calc(100vh-3.5rem)] bg-paper md:-mx-6 md:-my-6">
      <InstanceHeader
        instance={headerData}
        actionLoading={actionLoading}
        submissionCount={instance._count?.submissions ?? 0}
        onPublish={() => handleStatusChange("published")}
        onClose={() => setConfirmDialog("close")}
        onReopen={handleReopen}
        onDelete={() => setConfirmDialog("delete")}
        onExport={exportGrades}
        onRemind={handleRemind}
        onStartGrading={handleStartGrading}
        onTitleSave={(title) => saveInstance({ title }, "标题已更新")}
        onDueEdit={() => setDueOpen(true)}
      />
      {dueOpen && (
        <DueDateDialog
          dueAt={instance.dueAt}
          status={instance.status}
          penalized={submissions && normalizedRows.filter((row) => latePenaltyOf(row.evaluation)).length}
          autoReleaseAt={instance.releaseMode === "auto" ? instance.autoReleaseAt ?? null : null}
          onSave={async (dueAt, remind) => {
            await saveInstance({ dueAt }, "截止时间已更新");
            if (remind) void handleRemind();
          }}
          onClose={() => setDueOpen(false)}
        />
      )}

      <div className="bg-surface px-6 pt-4 pb-3 md:px-10">
        <ProgressSummaryPanel
          summary={progressSummary}
          loadError={submissionsError}
          onRetryLoad={() => void refreshSubmissions()}
          dueAt={instance.dueAt}
          groupAssigned={groupAssigned}
          canRemind={instance.status === "published"}
          releaseMode={(instance.releaseMode ?? "manual") as ReleaseMode}
          autoReleaseAt={instance.autoReleaseAt ?? null}
          onViewGroup={handleViewGroup}
          onReview={handleReviewAll}
          onRemind={handleRemind}
          releaseSettings={
            <ReleaseConfigCard
              releaseMode={(instance.releaseMode ?? "manual") as ReleaseMode}
              autoReleaseAt={instance.autoReleaseAt ?? null}
              defaultAutoReleaseAt={instance.dueAt}
              saving={releaseConfigSaving}
              onSave={handleSaveReleaseConfig}
            />
          }
        />
      </div>

      <div className="bg-surface px-6 md:px-10">
        <InstanceTabsNav
          value={tab}
          onChange={setTab}
          submittedCount={submissionsError ? null : normalizedRows.length}
        />
      </div>

      <div className="px-6 py-6 md:px-10 md:py-6">
        {/* Unit-FB1: 任务配置折叠卡 — 仅 overview tab 展示，避免其他 tab 噪声 */}
        {tab === "overview" && instance.task?.id && (
          <TaskConfigSummary
            taskId={instance.task.id}
            returnTo={`/teacher/instances/${instance.id}`}
          />
        )}
        {tab === "overview" && (
          <>
            <OverviewTab
              instance={{
                id: instance.id,
                title: instance.title,
                description: instance.description,
                taskType: instance.task.taskType,
                dueAt: instance.dueAt,
                publishedAt: instance.publishedAt,
                createdAt: instance.createdAt,
              }}
              stats={stats}
              missingCount={submissionsError ? null : (progressSummary.missing?.length ?? null)}
              loadError={submissionsError}
              onRetryLoad={() => void refreshSubmissions()}
              onRemind={handleRemind}
              onStartGrading={handleStartGrading}
              onPreviewStudent={handlePreviewStudent}
              onEditSnapshot={() => setSnapshotSheetOpen(true)}
            />
            {/* PR-15 bug 4: Study Buddy mini 模块 */}
            <div className="mt-5">
              <StudyBuddyMini
                taskInstanceId={instance.id}
                courseId={instance.course?.id ?? null}
              />
            </div>
          </>
        )}

        {tab === "submissions" && (
          <div className="space-y-6">
            <SubmissionsTab
              rows={normalizedRows}
              loading={false}
              onOpenGrading={handleOpenGrading}
              onExport={exportGrades}
              onBulkGrade={handleBulkGrade}
              onRelease={handleReleaseSubmission}
              onBatchRelease={handleBatchRelease}
              onRetryGrade={handleRetryGrade}
              releasingId={releasingSubmissionId}
              retryingId={retryingSubmissionId}
              bulkReleasing={bulkReleasing}
              view={submissionsView}
              onViewChange={setSubmissionsView}
              activeGroup={boardGroup}
              onActiveGroupChange={setBoardGroup}
              loadError={submissionsError}
              onRetryLoad={() => void refreshSubmissions()}
            />

            <DeletedSubmissions instanceId={instanceId} onRestore={() => void fetchData()} />

            {/* 讨论区（保留入口） */}
            <Card id="discussion-section">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base flex items-center gap-2">
                    <MessageSquare className="size-4" />
                    讨论区
                  </CardTitle>
                  {posts.length > 0 && (
                    <Badge variant="outline" className="text-xs">
                      {posts.length} 条讨论
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <Textarea
                    placeholder="发表讨论..."
                    value={newPostContent}
                    onChange={(e) => setNewPostContent(e.target.value)}
                    rows={2}
                  />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      onClick={handleCreatePost}
                      disabled={postingNew || !newPostContent.trim()}
                    >
                      {postingNew ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Send className="size-4" />
                      )}
                      发布
                    </Button>
                  </div>
                </div>

                <Separator />

                {postsLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                    <span className="ml-2 text-sm text-muted-foreground">
                      加载讨论...
                    </span>
                  </div>
                ) : posts.length === 0 ? (
                  <div className="text-center py-8">
                    <MessageSquare className="size-8 text-muted-foreground mx-auto" />
                    <p className="mt-2 text-sm text-muted-foreground">
                      暂无讨论，发布第一条讨论吧
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {posts.map((post) => (
                      <div key={post.id} className="space-y-2">
                        <div className="rounded-lg border p-3">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="text-sm font-medium">
                              {post.author.name}
                            </span>
                            <Badge
                              variant="outline"
                              className="text-[10px] px-1.5 py-0"
                            >
                              {roleLabels[post.author.role] || post.author.role}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {new Date(post.createdAt).toLocaleString("zh-CN")}
                            </span>
                          </div>
                          <p className="text-sm whitespace-pre-wrap">
                            {post.content}
                          </p>
                          <div className="mt-2">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                setReplyingTo(
                                  replyingTo === post.id ? null : post.id
                                );
                                setReplyContent("");
                              }}
                            >
                              <Reply className="size-3" />
                              回复
                            </Button>
                          </div>
                        </div>

                        {post.replies.length > 0 && (
                          <div className="ml-6 space-y-2">
                            {post.replies.map((reply) => (
                              <div
                                key={reply.id}
                                className="rounded-lg border border-dashed p-3"
                              >
                                <div className="flex items-center gap-2 mb-1">
                                  <span className="text-sm font-medium">
                                    {reply.author.name}
                                  </span>
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] px-1.5 py-0"
                                  >
                                    {roleLabels[reply.author.role] ||
                                      reply.author.role}
                                  </Badge>
                                  <span className="text-xs text-muted-foreground">
                                    {new Date(reply.createdAt).toLocaleString(
                                      "zh-CN"
                                    )}
                                  </span>
                                </div>
                                <p className="text-sm whitespace-pre-wrap">
                                  {reply.content}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}

                        {replyingTo === post.id && (
                          <div className="ml-6 space-y-2">
                            <Textarea
                              placeholder="输入回复..."
                              value={replyContent}
                              onChange={(e) => setReplyContent(e.target.value)}
                              rows={2}
                              autoFocus
                            />
                            <div className="flex items-center gap-2 justify-end">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setReplyingTo(null);
                                  setReplyContent("");
                                }}
                              >
                                取消
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => handleReply(post.id)}
                                disabled={
                                  postingReply || !replyContent.trim()
                                }
                              >
                                {postingReply ? (
                                  <Loader2 className="size-4 animate-spin" />
                                ) : (
                                  <Reply className="size-4" />
                                )}
                                回复
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {tab === "contexts" && instance.course && (
          <ContextSourcesPanel
            courseId={instance.course.id}
            chapterId={instance.chapter?.id ?? null}
            sectionId={instance.section?.id ?? null}
            taskId={instance.task.id}
            taskInstanceId={instance.id}
            title="本任务额外上下文"
            description="上传只服务于这次发布的任务的讲义、案例、题目解析或教师说明。学习伙伴会优先引用这些材料，再回退到任务、小节、章节和课程素材。"
          />
        )}

        {tab === "contexts" && !instance.course && (
          <Card className="border-line bg-surface shadow-fs">
            <CardContent className="py-10 text-center text-sm text-ink-4">
              这个任务未绑定课程，无法挂载教学上下文素材。
            </CardContent>
          </Card>
        )}

        {tab === "insights" && (
          <InsightsTab
            instanceId={instance.id}
          />
        )}

        {tab === "analytics" && (
          <AnalyticsTab rows={normalizedRows} taskType={instance.task.taskType} instanceId={instanceId} />
        )}
      </div>

      <AlertDialog
        open={confirmDialog === "close"}
        onOpenChange={(open) => !open && setConfirmDialog(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>关闭任务</AlertDialogTitle>
            <AlertDialogDescription>
              关闭后学生无法继续答题，已提交的答卷仍可在「成绩」中回看。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionLoading}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleCloseConfirmed}
              disabled={actionLoading}
              variant="destructive"
            >
              {actionLoading ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  关闭中...
                </>
              ) : (
                "确认关闭"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confirmDialog === "delete"}
        onOpenChange={(open) => !open && setConfirmDialog(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除已发布的任务</AlertDialogTitle>
            <AlertDialogDescription>
              删除后无法恢复，且这个任务下若有讨论 / 报告等数据将一并清除。确认删除？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionLoading}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirmed}
              disabled={actionLoading}
              variant="destructive"
            >
              {actionLoading ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  删除中...
                </>
              ) : (
                "确认删除"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SnapshotEditSheet
        open={snapshotSheetOpen}
        onOpenChange={setSnapshotSheetOpen}
        instanceId={instanceId}
        taskType={
          (instance.task.taskType as
            | "simulation"
            | "quiz"
            | "subjective") ?? "simulation"
        }
        snapshot={instance.taskSnapshot ?? null}
        gradedCount={normalizedRows.filter((row) => row.status === "graded").length}
        onSaved={() => {
          void handleSnapshotSaved();
        }}
      />

      <GradingDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        submissionId={activeSubmissionId}
        showAiSuggestion={true}
        onSaved={handleDrawerSaved}
        onNext={handleDrawerNext}
        releaseMode={(instance.releaseMode ?? "manual") as ReleaseMode}
        autoReleaseAt={instance.autoReleaseAt ?? null}
      />
    </div>
  );
}
