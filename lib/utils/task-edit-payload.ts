/** 任务编辑页保存时用的小工具 */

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
 * 保存时要发的整段提示。三个框都没动过返回 undefined，原来那段一个字不碰
 * （老提示不是这个格式，框里显示不出来，也不能因此丢了）；老师都清空了返回 null，清掉。
 */
export function editedSystemPrompt(previous: string | null | undefined, sections: PromptSections): string | null | undefined {
  const before = parsePromptSections(previous);
  const texts = [sections.persona, sections.dialogueStyle, sections.constraints].map((text) => text.trim());
  if (texts.join("\0") === Object.values(before).join("\0")) return undefined;
  const parts = SECTION_TITLES.flatMap((title, i) => (texts[i] ? [`【${title}】\n${texts[i]}`] : []));
  return parts.length > 0
    ? `你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：\n\n{scenario}\n\n${parts.join("\n\n")}`
    : null;
}

/**
 * 任务页显示、修改的是哪个班：地址里指定的那个；没指定、或不是自己管得到的，用最近发布、还开着的。
 * 从没发布过的任务改的是任务本身，不默认选班级。
 */
export function classToEdit<T extends { id: string; status: string }>(classes: T[], wanted: string | null, published: boolean): T | undefined {
  const asked = classes.find((row) => row.id === wanted);
  if (asked || !published) return asked;
  const out = classes.filter((row) => row.status !== "draft");
  return out.find((row) => row.status === "published") ?? out[0];
}
