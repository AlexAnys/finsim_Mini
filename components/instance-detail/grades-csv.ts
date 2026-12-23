import { latestGradedPerStudent } from "@/lib/metrics/scores";
import type { RawSubmission } from "./submissions-utils";

const STATUS_LABELS: Record<string, string> = {
  submitted: "待批改",
  grading: "批改中",
  graded: "已批改",
  failed: "批改失败",
};

/** 表格里的一格：含逗号、引号、换行的加引号；以 = + - @ 开头的文字前面加单引号，Excel 不会当公式执行 */
function cell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) && value !== "-" ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function time(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "-";
}

/**
 * 「导出成绩」的表格内容。没批出来的（批改失败、需复核、还在批）分数写「-」，不写 0，免得被当成零分录进成绩册。
 * members 是这个任务该交的人；给了就把没交的也列出来，不知道（按分组布置）时传 null。
 */
export function gradesCsv(
  submissions: readonly RawSubmission[],
  members: ReadonlyArray<{ id: string; name: string }> | null,
): string {
  // 交过几次的，班级均分只算最近一次批完的那份，在表里标出来
  const counted = new Set(latestGradedPerStudent(submissions.map((sub) => ({ ...sub, studentId: sub.student.id }))).map((sub) => sub.id));
  const rows = submissions.map((sub) => {
    const scored = sub.status === "graded" && sub.score !== null && sub.score !== undefined;
    return [
      sub.student.name,
      sub.status === "graded" && sub.reviewReason && !sub.releasedAt ? "需复核" : STATUS_LABELS[sub.status] ?? sub.status,
      scored ? String(sub.score) : "-",
      scored && sub.maxScore !== null && sub.maxScore !== undefined ? String(sub.maxScore) : "-",
      time(sub.submittedAt),
      time(sub.gradedAt),
      counted.has(sub.id) ? "是" : "否",
    ];
  });
  const submitted = new Set(submissions.map((sub) => sub.student.id));
  const missing = (members ?? []).filter((member) => !submitted.has(member.id)).map((member) => [member.name, "未提交", "-", "-", "-", "-", "-"]);
  const table = [["学生姓名", "状态", "分数", "满分", "提交时间", "批改时间", "计入均分"], ...rows, ...missing];
  // 开头的标记让 Excel 按中文编码打开
  return "\uFEFF" + table.map((row) => row.map(cell).join(",")).join("\r\n");
}
