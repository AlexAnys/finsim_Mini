// 只接受代码里使用的版本号（v5、simulation-dialogue-v4 等），不展示旧记录的自由文本。
const summaryPattern = /^提示词 (?:[a-z]+-)*v\d+ · 输入 \d+ 字$/;

export function isRunSummary(value: string | null): value is string {
  return value !== null && summaryPattern.test(value);
}

export function buildRunSummary(version: string, inputSize: number): string | null {
  const summary = `提示词 ${version} · 输入 ${inputSize} 字`;
  return isRunSummary(summary) ? summary : null;
}
