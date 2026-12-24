import type { AIFeature } from "@/lib/types";

/**
 * 全站文字 AI 用哪个模型，只在这里定：环境变量、老师的「AI 设置」、数据库里以前存过的选择都不再起作用。
 * 这个名字由 DeepSeek 自动指到最新一版 Flash。改这里会改变评分，先按 tests/grading-samples/README.md 重批固定样本。
 */
export const TEXT_MODEL = "deepseek-flash";
/** 按评分标准打分的两项暂时留在 Pro：同一份作答，Flash 的平均分会差 5 分以上（2026-12-24 固定样本，PR #160） */
const RUBRIC_GRADING_MODEL = "deepseek-v4-pro";

export function modelFor(feature: AIFeature): string {
  return feature === "evaluation" || feature === "subjectiveGrade" ? RUBRIC_GRADING_MODEL : TEXT_MODEL;
}
