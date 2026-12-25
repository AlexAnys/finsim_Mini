/**
 * 客户的人设：老师写了的照老师的，没写就用系统当前的默认（下面的 DEFAULT_PERSONA）。
 *
 * 以前建任务的向导会把下面三段默认话原样存进每个任务，之后默认再怎么改，老任务都用不上。
 * 所以一字不差的当成「老师没写」；老师改过的一字不动。
 */
const OLD_DEFAULT_SECTIONS = [
  `你是一个普通人，对理财知识了解不多，但愿意学习和听取专业建议。
你有自己的顾虑和偏好，但你不是一个"油盐不进"的人。当理财经理给出合理解释时，你会逐渐理解和接受。
你会主动提出与对话目标相关的问题，推动对话朝有意义的方向发展。`,
  `用中文回复，语气自然，像真实客户聊天一样。不要使用 Markdown 符号或列表格式。
每条回复 2-4 句话。可以分享自己的想法、提出疑问、或回应理财经理的建议。
当理财经理解释得好时，表示认可并追问更深入的问题。
当理财经理说得不清楚时，礼貌地请求进一步解释，而不是直接拒绝。
不要一味表达不信任或完全拒绝风险。你是来寻求帮助的，不是来刁难人的。`,
  `不要暴露你是 AI 或模拟角色。
不要重复理财经理刚说过的话。
不要无端制造对抗或拒绝所有建议。`,
];

/** 向导和任务页拼人设时，系统加在最前面的那一段 */
const WRAPPER = "你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：\n\n{scenario}";

/** 老师没写人设时用这份；改了这里，所有没写人设的任务当场都用新的 */
const DEFAULT_PERSONA = `你是一个普通人，对理财了解不多，愿意听专业建议。对方讲得有道理，你就接受；和你的实际情况对不上的，你会直说，但不抬杠。`;

/**
 * 客户实际用的人设（{scenario} 还没换成场景）：老师写过的段照用，没写核心人设就补上系统默认的。
 * 老师整个自己写的提示（开头不是系统那段套话）原样用。
 */
export function clientPersona(stored: string | null | undefined): string {
  const [head, ...sections] = (stripLegacyMoodBlock(stored) ?? "").split(/\n\n(?=【(?:核心人设|对话风格|禁止行为)】\n)/);
  const own = sections.filter((s) => !isOldDefault(s.slice(s.indexOf("\n") + 1)));
  if (head && head !== WRAPPER) return [head, ...own].join("\n\n");
  const character = own.some((s) => s.startsWith("【核心人设】")) ? [] : [`【核心人设】\n${DEFAULT_PERSONA}`];
  return [WRAPPER, ...character, ...own].join("\n\n");
}

/** 这一段是不是以前向导预填的默认话 */
export function isOldDefault(section: string): boolean {
  return OLD_DEFAULT_SECTIONS.includes(section.trim());
}

/**
 * 剥除 systemPrompt 中残留的旧 5 档 [MOOD:] 指令块
 * （PR-7B 已切到 8 档 JSON 协议，运行时由 ai.service.chatReply 注入）。
 *
 * 匹配模式：
 * - 整段 `\n\n【情绪标签】\n在每条回复末尾附加：[MOOD: ...]\n- HAPPY: ... - ANGRY: ...`
 * - 落单的 `[MOOD: HAPPY|NEUTRAL|...]` 列表残片
 *
 * 不动 transcript 里的 [MOOD:] tag（那是 evaluation 阶段的 legacy data，
 * lib/services/ai.service.ts evaluation prompt 仍兼容处理）。
 */
export function stripLegacyMoodBlock(prompt: string | null | undefined): string | undefined {
  if (!prompt) return undefined;
  let cleaned = prompt;
  // 1) 整段【情绪标签】块：从【情绪标签】开始，吃到下一个【块】之前，或字符串末尾。
  //    这样 5 档 [MOOD:] 列表 + 5 行 - HAPPY/.../- ANGRY 全清。
  cleaned = cleaned.replace(
    /\s*【情绪标签】[\s\S]*?(?=\n\s*【|$)/g,
    "",
  );
  // 2) 兜底：落单的 [MOOD: HAPPY|NEUTRAL|... ] 列表残片（无【情绪标签】块）
  cleaned = cleaned.replace(
    /\s*\[MOOD:\s*HAPPY\s*\|[^\]]*\]\s*/g,
    " ",
  );
  // 3) 末尾"在每条回复末尾附加"残句
  cleaned = cleaned.replace(
    /\s*在每条回复末尾附加[：:][^\n]*\n?/g,
    "",
  );
  // 4) "- HAPPY:" / "- NEUTRAL:" / "- CONFUSED:" / "- SKEPTICAL:" / "- ANGRY:" 5 档残行（如果【情绪标签】块没把它们包含进来的兜底）
  cleaned = cleaned.replace(
    /\n\s*-\s*(?:HAPPY|NEUTRAL|CONFUSED|SKEPTICAL|ANGRY)[：:][^\n]*/g,
    "",
  );
  cleaned = cleaned.trim();
  return cleaned === "" ? undefined : cleaned;
}
