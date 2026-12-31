import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TeacherGreetingHeader } from "@/components/teacher-dashboard/greeting-header";
import { KpiStrip } from "@/components/teacher-dashboard/kpi-strip";
import { buildKpiSummary } from "@/lib/utils/teacher-dashboard-transforms";

it.each([
  [3, 0, 0, 0],
  [0, 2, 0, 0],
  [3, 2, 0, 0],
  [0, 0, 4, 0],
  [1, 2, 4, 3],
  [0, 0, 0, 0],
])("首页分别显示等待 %i、待公布 %i、不自动公布 %i、失败 %i 份", (
  waiting, unreleased, held, failed,
) => {
  const summary = buildKpiSummary({
    courses: [],
    taskInstances: [],
    statsPendingCount: waiting + failed,
    periodSubmissions: [
      { status: "graded", taskInstanceId: "A" },
      ...Array.from({ length: waiting }, () => ({ status: "submitted", taskInstanceId: "A" })),
      ...Array.from({ length: failed }, (_, i) => ({ status: "failed", taskInstanceId: i ? "B" : "A" })),
    ],
  });
  const strip = renderToStaticMarkup(createElement(KpiStrip, {
    data: { ...summary, submittedDelta: null, unreleasedCount: unreleased, heldUnreleasedCount: held },
    onReviewClick: () => {},
  }));
  const header = renderToStaticMarkup(createElement(TeacherGreetingHeader, {
    dateLine: "今天", todayClassCount: 0, publishedThisWeek: 0,
    unreleasedCount: unreleased, waitingCount: summary.waitingCount, failedCount: summary.failedCount,
  })).replace(/<[^>]+>/g, "");
  expect(header).toContain(`待公布 ${unreleased} 份`);
  const button = strip.match(/<button[^>]*aria-label="待公布成绩[^"]*"[^>]*>(.*?)<\/button>/)?.[1];
  expect(button).toContain(`>${unreleased}</`);
  expect(button).not.toMatch(/<a |等待出分|批改失败/);
  expect(button?.includes(`${held} 份不会自动公布`)).toBe(held > 0);
  for (const output of [strip, header]) {
    expect(output.includes(`等待出分 ${waiting} 份`)).toBe(waiting > 0);
    expect(output.includes(`批改失败 ${failed} 份`)).toBe(failed > 0);
  }
  expect(strip.includes('href="/teacher/instances/B?tab=submissions"')).toBe(failed > 0);
});

it("没有任务实例的失败也计入总数，不生成无效链接，数据更新不同步时等待份数不为负", () => {
  const data = buildKpiSummary({
    courses: [], taskInstances: [], statsPendingCount: 0,
    periodSubmissions: [{ status: "failed", taskInstanceId: null }],
  });
  expect(data).toMatchObject({ failedCount: 1, waitingCount: 0, failedInstanceId: null });
  const html = renderToStaticMarkup(createElement(KpiStrip, {
    data: { ...data, submittedDelta: null, unreleasedCount: 0 },
  }));
  expect(html).toContain("批改失败 1 份");
  expect(html).not.toContain("去处理");
});
