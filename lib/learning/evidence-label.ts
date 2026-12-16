/**
 * 新教学模式的评分依据带对话编号和来源（学生 / 对话方 / 配置）；原来的评分依据没有编号，不加前缀。
 */
export function evidenceSource(ev: { sourceId?: string; role?: string }): string {
  if (!ev.sourceId) return "";
  const who = ev.role === "ai" ? "对话方" : ev.role === "assets" ? "配置" : "学生";
  return ev.sourceId === "ASSETS" ? who + " " : ev.sourceId + " " + who + " ";
}
