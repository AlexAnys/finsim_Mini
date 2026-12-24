import type { ZodError } from "zod";
import { MAX_QUESTION_POINTS } from "@/lib/utils/task-points";

/**
 * 老师的任务没通过检查时，说清楚是哪一题、哪里不对。以前只说「请求参数错误」，几十道题要自己一道道找。
 */
const LISTS: Record<string, (n: number) => string> = {
  quizQuestions: (n) => `第 ${n} 题`,
  scoringCriteria: (n) => `第 ${n} 条评分标准`,
  allocationSections: (n) => `第 ${n} 组配置`,
};
const FIELDS: Record<string, string> = {
  "quizQuestions.prompt": "题干不能为空",
  "quizQuestions.points": `分值只能是 1 到 ${MAX_QUESTION_POINTS} 分，要是整数`,
  "quizQuestions.difficulty": "难度要在 1 到 5 之间",
  "quizQuestions.options": "有选项没写内容",
  "scoringCriteria.name": "名称不能为空，最多 200 字",
  "scoringCriteria.maxPoints": "分值至少 1 分，要是整数",
  "allocationSections.label": "名称不能为空，最多 200 字",
  "allocationSections.items": "有配置项没写名称，或名称超过 200 字",
  taskName: "任务名称不能为空，最多 200 字",
  title: "任务名称不能为空，最多 200 字",
  description: "任务说明太长，请删短一些",
  timeLimitMinutes: "时间限制至少 1 分钟，要是整数",
  startDifficulty: "起始难度要在 1 到 5 之间",
  maxQuestions: "出题数至少 1 题，要是整数",
  difficultyStep: "难度步长至少 1，要是整数",
  classId: "没选中班级，请刷新页面后再试",
  courseId: "没认出是哪门课，请刷新页面后再试",
};

export function taskProblem(error: ZodError): string {
  const problems = error.issues.map((issue) => {
    const path = issue.path.filter((part): part is string | number => typeof part !== "symbol");
    const at = path.findIndex((part) => typeof part === "string" && part in LISTS);
    const index = path[at + 1];
    if (at >= 0 && typeof index === "number") {
      const list = String(path[at]);
      return `${LISTS[list](index + 1)}：${FIELDS[`${list}.${String(path[at + 2])}`] ?? own(issue.message) ?? "内容不完整"}`;
    }
    return FIELDS[String(path.at(-1))] ?? own(issue.message);
  });
  const known = [...new Set(problems.map((text) => text ?? "有内容没填对，请检查后再试"))];
  // 说得清的排前面
  known.sort((a, b) => Number(a.startsWith("有内容没填对")) - Number(b.startsWith("有内容没填对")));
  return known.slice(0, 3).join("；") + (known.length > 3 ? `；还有 ${known.length - 3} 处` : "");
}

/** 检查规则里自己写的中文说明；没写的是英文，不给老师看 */
function own(message: string): string | undefined {
  return /[\u4e00-\u9fff]/.test(message) ? message : undefined;
}
