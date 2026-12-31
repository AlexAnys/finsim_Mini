/** 沿用向导的本地时间输入和发布时起 14 天的默认值。 */
export function resolveDueAt(input: string, now = new Date()): Date {
  return input ? new Date(input) : new Date(now.getTime() + 14 * 86_400_000);
}
