import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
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
