import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ContextSourcesPanel } from "@/components/course/context-sources-panel";
import { CourseContextSourcesTab } from "@/components/course/course-context-sources-tab";
import { InstanceTabsNav } from "@/components/instance-detail/tabs-nav";
import { WeeklyInsightModal } from "@/components/teacher-dashboard/weekly-insight-modal";

// 在 node 下直接渲染打开的弹窗内容，不依赖浏览器里的 portal。
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
  DialogContent: "section", DialogHeader: "header", DialogTitle: "h2", DialogDescription: "p", DialogFooter: "footer",
}));

it("课程和任务的标签与资料页名称一致，任务标签仍使用 contexts", () => {
  const course = renderToStaticMarkup(createElement(CourseContextSourcesTab, {
    courseId: "course", courseTitle: "课程", chapters: [],
  }));
  const task = renderToStaticMarkup(createElement(ContextSourcesPanel, { courseId: "course" }));
  const tabs = renderToStaticMarkup(createElement(InstanceTabsNav, {
    value: "contexts", submittedCount: 0, onChange: () => {},
  }));
  expect(course).toContain("课程资料");
  expect(task).toContain("任务资料");
  expect(tabs).toContain('id="tab-contexts"');
  expect(tabs).toContain("任务资料");
  expect(course + task + tabs).not.toContain("上下文");
});

it.each([false, true])("本周洞察保留生成时间和参考份数，隐藏模型与用量（缓存 %s）", (cached) => {
  const html = renderToStaticMarkup(createElement(WeeklyInsightModal, {
    open: true, loading: false, error: null, onOpenChange: () => {}, onRegenerate: () => {},
    data: {
      payload: {
        weakConceptsByCourse: [], classDifferences: [], studentClusters: [],
        upcomingClassRecommendations: [], highlightSummary: "本周摘要",
      },
      generatedAt: "2026-12-30T04:00:00Z", windowStart: "2026-12-22", windowEnd: "2026-12-29",
      submissionCount: 96, sampledSubmissionCount: 80, cached,
      modelUsed: "vendor:sample-model", inputTokens: 13579, outputTokens: 24680, durationMs: 800,
    },
  }));
  expect(html).toContain("共 96 份");
  expect(html).toContain("AI 参考了 80 份（已去掉姓名）");
  expect(html).toContain(cached ? "2026-12-30" : "生成于");
  expect(html).not.toMatch(/sample-model|tokens|13579|24680|耗时/);
});
