/**
 * AI 批改出分时该不该当场公布：
 * - auto + 没设时间，或时间已到 → 现在公布
 * - auto + 时间没到 → null（等定时自动公布）
 * - manual，或独立任务（没有 instance）→ null（老师自己公布）
 */
export function computeReleasedAtForGrading(args: {
  releaseMode: "auto" | "manual" | null | undefined;
  autoReleaseAt: Date | null | undefined;
  now?: Date;
}): Date | null {
  const now = args.now ?? new Date();
  if (args.releaseMode !== "auto") return null;
  if (!args.autoReleaseAt) return now;
  return args.autoReleaseAt.getTime() <= now.getTime() ? now : null;
}
