import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { emptyStudentCardForm, StudentCardWizardSection } from "@/components/student-card/student-card-wizard-section";
import { resolveDueAt } from "@/lib/utils/task-due";
import { nextOpen } from "@/components/task-wizard/optional-section";
import { WizardStepSim } from "@/components/task-wizard/wizard-step-sim";
import { WizardStepReview } from "@/components/task-wizard/wizard-step-review";

const simulation = {
  scenario: "储蓄规划",
  openingLine: "我想存钱",
  requirements: ["核实目标"],
  scoringCriteria: [{ name: "可行性", maxPoints: 10, description: "" }],
  totalPoints: 10,
  allocationSections: [{ label: "组合", items: [{ label: "存款", defaultValue: 73 }] }],
};

const noop = () => {};
function edit(overrides: Partial<ComponentProps<typeof WizardStepSim>> = {}) {
  return renderToStaticMarkup(createElement(WizardStepSim, {
    ...simulation, errors: {}, simPersona: "", simDialogueStyle: "", simConstraints: "",
    onScenario: noop, onOpeningLine: noop, onSimPersona: noop, onSimDialogueStyle: noop,
    onSimConstraints: noop, onRequirementAdd: noop, onRequirementRemove: noop, onRequirementChange: noop,
    onCriterionAdd: noop, onCriterionRemove: noop, onCriterionChange: noop,
    onAllocSectionAdd: noop, onAllocSectionRemove: noop, onAllocSectionLabel: noop,
    onAllocItemAdd: noop, onAllocItemRemove: noop, onAllocItemChange: noop,
    ...overrides,
  }));
}

function review(overrides: Partial<ComponentProps<typeof WizardStepReview>> = {}) {
  return renderToStaticMarkup(createElement(WizardStepReview, {
    ...simulation, taskType: "simulation", taskName: "制定计划", description: "",
    timeLimitMinutes: "", quizMode: "fixed", showResult: false, questions: [],
    prompt: "", allowAttachment: false,
    recipientName: "演示一班", classCount: 1, dueAt: "", cardEnabled: false,
    ...overrides,
  }));
}

it("旧草稿保留资产名称，编辑和预览都不再显示不会保存的默认比例", () => {
  const editor = edit();
  expect(editor).toContain("存款");
  expect(editor).not.toContain('placeholder="默认值"');
  expect(editor).toContain("学生作答时填写比例，初始都是 0");
  const preview = review();
  expect(preview).toContain("存款");
  expect(preview).not.toContain("73%");
});

it("空白配置默认收起，主要字段仍可编辑", () => {
  const page = edit({ simPersona: " ", allocationSections: [{ label: "", items: [{ label: " " }] }] });
  expect(page).toContain("使用系统默认客户");
  expect(page).toContain("未启用");
  expect(page).not.toContain('id="simPersona"');
  expect(page).not.toContain("添加分区");
  for (const text of ['id="scenario"', 'id="openingLine"', "添加要求", "添加标准"]) {
    expect(page).toContain(text);
  }
});

it("已有内容自动展开，摘要只计入会保存的项，并提示漏填的分区名", () => {
  const page = edit({
    simPersona: "稳健", simDialogueStyle: "简明",
    allocationSections: [
      { label: "组合", items: [{ label: "存款" }, { label: "" }] },
      { label: " ", items: [{ label: "基金" }] },
    ],
  });
  expect(page).toContain('id="simPersona"');
  expect(page).toContain("已填 2/3 项");
  expect(page).toContain("1 个分区 · 1 项");
  expect(page).toContain("有分区没写名称，不会保存");
  expect(page).toContain("基金");
});

it("AI 从空白填入时展开，清空时不收起，手动收起后有内容也不重复展开", () => {
  expect(nextOpen({ open: false, hadContent: false }, true)).toBe(true);
  expect(nextOpen({ open: true, hadContent: true }, false)).toBe(true);
  expect(nextOpen({ open: false, hadContent: true }, true)).toBe(false);
  expect(nextOpen({ open: false, hadContent: false }, false)).toBe(false);
});

it("预览说明截止时间和手动公布，多班才提醒只发给当前班", () => {
  const single = review();
  expect(single).toContain("演示一班");
  expect(single).toContain("未填写，默认两周后");
  expect(single).toContain("默认由你手动公布，公布后学生才看得到");
  expect(single).not.toContain("这次只发给这个班");
  const multiple = review({ recipientName: "演示二班", classCount: 3, dueAt: "2030-05-10T17:30" });
  expect(multiple).toContain("演示二班");
  expect(multiple).toContain("本课共 3 个班，这次只发给这个班");
  expect(multiple).toContain("17:30");
  expect(multiple).not.toContain("默认两周后");
});

it("班级名没读到时明确提醒检查，不把未知班级说成准备就绪", () => {
  const page = review({ recipientName: null });
  expect(page).toContain("没有读到接收班级，请关闭后在课程页检查班级");
  expect(page).not.toContain("准备就绪");
  expect(review({ dueAt: "invalid" })).toContain("请回到基本信息检查截止时间");
});

it("只有启用消费优化卡时，配置和预览两步都提示手动复核", () => {
  const card = (enabled: boolean) => renderToStaticMarkup(createElement(StudentCardWizardSection, {
    value: { ...emptyStudentCardForm(), enabled }, onChange: noop,
  }));
  const reminder = "系统会核对卡片的计算结果，AI 初评不单独核查整张卡片，请在公布成绩前结合卡片复核。";
  expect(card(true)).toContain(reminder);
  expect(card(true)).not.toContain("卡片的评价标准请写进");
  expect(review({ cardEnabled: true })).toContain(reminder);
  expect(card(false)).not.toContain(reminder);
  expect(review()).not.toContain(reminder);
  expect(review({ cardEnabled: true, taskType: "quiz" })).not.toContain(reminder);
});

it("向导留空按 14 天计算，填了按原来的本地日期时间计算", () => {
  const now = new Date("2026-12-30T01:00:00Z");
  expect(resolveDueAt("", now).toISOString()).toBe("2027-01-13T01:00:00.000Z");
  expect(resolveDueAt("2030-05-10T17:30", now)).toEqual(new Date(2030, 4, 10, 17, 30));
  expect(now.toISOString()).toBe("2026-12-30T01:00:00.000Z");
});
