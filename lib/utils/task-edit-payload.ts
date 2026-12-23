/** 任务编辑页保存、复制时用的小工具 */

const SECTION_TITLES = ["核心人设", "对话风格", "禁止行为"] as const;

export interface PromptSections {
  persona: string;
  dialogueStyle: string;
  constraints: string;
}

/** 从模拟客户的整段提示里取出编辑页的三个框 */
export function parsePromptSections(systemPrompt: string | null | undefined): PromptSections {
  const [persona, dialogueStyle, constraints] = SECTION_TITLES.map((title) =>
    (systemPrompt ?? "").match(new RegExp(`【${title}】\\n([\\s\\S]*?)(?=\\n\\n【|$)`))?.[1]?.trim() ?? "",
  );
  return { persona, dialogueStyle, constraints };
}

/**
 * 三个框都空时要不要清掉原来的提示：
 * 原来的提示里有这三段，说明是老师自己清空的，返回 null 清掉；
 * 原来的提示不是这个格式，框里本来就显示不出来，返回 undefined 保持原样。
 */
export function clearedSystemPrompt(previous: string | null | undefined): null | undefined {
  return Object.values(parsePromptSections(previous)).some(Boolean) ? null : undefined;
}

/** 复制成新任务：以原设置为底，盖上编辑页里的改动；null 是清空，undefined 是没改。创建接口不收 null，一律去掉 */
export function mergeForCopy(
  original: object | null | undefined,
  edited: object | null | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(original ?? {}) };
  for (const [key, value] of Object.entries(edited ?? {})) {
    if (value !== undefined) merged[key] = value;
  }
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null && value !== undefined));
}
