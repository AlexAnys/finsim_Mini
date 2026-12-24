/** Redact teacher-only material at every student response boundary, including nested snapshots. */
const TEACHER_FIELDS = new Set([
  "correctOptionIds", "correctAnswer", "referenceAnswer", "explanation",
  "systemPrompt", "evaluatorPersona", "strictnessLevel",
  // 对话记录核对结果、AI 评分要老师复核的原因只给老师看
  "reviewReason", "reviewReasons", "evidenceCheck",
  // 新教学模式：角色掌握的事实和账本最低预算只给老师和 AI 看
  "privateFacts", "minimum",
  // 老师改掉的开场白，只在交卷核对时用
  "previousOpeningLines",
]);
export function studentTaskView<T>(value: T): T {
  if (Array.isArray(value)) return value.map(studentTaskView) as T;
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  // Preserve Prisma Decimal and other scalar serializers.
  if ("toJSON" in value && typeof value.toJSON === "function") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !TEACHER_FIELDS.has(key))
    .map(([key, child]) => [key, studentTaskView(child)])) as T;
}
