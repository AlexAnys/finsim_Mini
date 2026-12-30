import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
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
