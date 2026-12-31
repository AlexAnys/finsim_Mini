import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WizardStepType } from "@/components/task-wizard/wizard-step-type";
import { TASK_TYPE_META, type TaskType } from "@/components/task-wizard/wizard-types";

function render(taskType: TaskType) {
  return renderToStaticMarkup(createElement(WizardStepType, { taskType, onChange: () => {} }));
}

it("模拟对话整行推荐，另外两种题型只保留展开入口和文字提示", () => {
  const page = render("simulation");
  expect(page).toContain("推荐");
  expect(page).toContain('aria-expanded="false"');
  expect(page).toContain("测验、主观题");
  expect(page).not.toContain(TASK_TYPE_META.quiz.desc);
  expect(page).not.toContain(TASK_TYPE_META.subjective.desc);
});

it.each(["quiz", "subjective"] as const)("恢复 %s 草稿时展开，并选中原题型", (type) => {
  const page = render(type);
  expect(page).toContain('aria-expanded="true"');
  const selected = page.split("</button>").filter(button => button.includes('aria-pressed="true"'));
  expect(selected).toHaveLength(1);
  expect(selected[0]).toContain(TASK_TYPE_META[type].desc);
});
