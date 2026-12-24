import { clientQuestions, hasClosed, MAX_CLIENT_QUESTIONS } from "@/lib/simulation/client-questions";
import { clientPersona } from "@/lib/simulation/client-persona";
import type { PromptBuilder } from "./types";

/** 老师要看学生什么：客户只围着这些问。由 lib/simulation/client-brief.ts 从发布的任务里取 */
export interface ClientBrief {
  /** 老师写的「对话要求」，一条一项 */
  requirements: string[];
  /** 评分标准的名字和说明 */
  criteria: Array<{ name: string; description?: string | null }>;
  /** 任务描述、课程和章节、这一节素材的概念：只用来看懂要考什么 */
  taskDescription?: string | null;
  course?: string;
  concepts?: string[];
  /** 学生要交给客户看的东西：「资产配置」「消费优化卡」 */
  handIn?: string;
  /** 老师在消费优化卡上写好的收支。学生看得到，客户说的要和它一样 */
  account?: string;
}

/** 对话里的一条。end：客户说完这句就收尾了；handIn：这句是客户看了学生交来的配置或卡片之后说的 */
export interface ChatTurn {
  role: string;
  text: string;
  end?: boolean;
  handIn?: boolean;
}

export interface SimulationChatOpts {
  systemPrompt?: string;
  scenario: string;
  /** 评分维度的名字：给 student_perf、deviated_dimensions 用 */
  objectives: string[];
  brief?: ClientBrief;
  messageType: "user_message" | "config_submission" | "card_submission";
  /** 整段对话，不截断：看不到前面，客户会重复问、前后说法对不上 */
  transcript: ChatTurn[];
  allocations?: Array<{ label: string; items: Array<{ label: string; value: number }> }>;
  /** card_submission 时学生发来的作答卡（已由服务端按 lib/student-card 渲染成文字） */
  cardText?: string;
}

export const SIMULATION_CHAT_PROMPT_VERSION = "v2";

function buildPersonaPrompt(opts: SimulationChatOpts): string {
  const persona = clientPersona(opts.systemPrompt);
  return persona.includes("{scenario}") ? persona.replace("{scenario}", () => opts.scenario) : `${persona}\n\n${opts.scenario}`;
}

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

function buildBriefBlock(opts: SimulationChatOpts): string {
  const { requirements, criteria, taskDescription, course, concepts }: ClientBrief =
    opts.brief ?? { requirements: [], criteria: opts.objectives.map((name) => ({ name })) };
  const context = [
    taskDescription?.trim() && `任务说明：${taskDescription.trim()}`,
    course && `课程：${course}`,
    concepts?.length && `这一节的概念：${concepts.join("、")}`,
  ].filter(Boolean);
  return [
    "【老师要看的】只给你看。不告诉对方，也不提“要求”“评分”“作业”。",
    requirements.length ? `对话要求：\n${bullets(requirements)}` : "",
    criteria.length ? `评分标准：\n${bullets(criteria.map((c) => (c.description?.trim() ? `${c.name}：${c.description.trim()}` : c.name)))}` : "",
    context.length ? `下面这些只用来看懂上面要考什么，不是让你多问，也不许念给对方听：\n${context.join("\n")}` : "",
  ].filter(Boolean).join("\n");
}

export const buildSimulationChatPrompt: PromptBuilder<SimulationChatOpts> = (opts) => {
  const isCard = opts.messageType === "card_submission";
  const handedIn = opts.messageType !== "user_message";
  const handIn = opts.brief?.handIn;

  const systemPrompt = `${buildPersonaPrompt(opts)}${opts.brief?.account ? `\n\n你的收支（对方也看得到，说到时照这里）：${opts.brief.account}` : ""}

你在一次教学用的咨询里扮演这位客户，对面的理财经理是学生。让对话像真的，让学生有机会把该会的都用出来，然后把对话收住。

${buildBriefBlock(opts)}

【怎么聊】和上面的角色设定有冲突时，照这里。
1. 先回应对方刚说的：他问你情况，就直接回答；他给了建议，就说你接不接受、为什么。
2. 每次开口前把整段对话看一遍，【老师要看的】里哪些对方已经谈到了。谈到就算，谈得深不深、对不对都不用你管，不追着他说得更细。
3. 有一样他一直没谈到，你也没问过，而话正好说到附近，或者他的建议已经说完了，就用客户自己的话问一句，把他引过去。不照搬上面的字眼，不说“你说的”他没说过的话。问得大一点，让他自己展开，不要把答案说出来。
4. 每样只问一次。他没答、答偏了、只答一半，都放下，不换个说法再问。像“表达专业”“有礼貌”这种客户问不出来的，不问。
5. 一条回复最多问一件事、一个问号，不用“还有”再带一件，不把对方的话重复一遍再加问号。对方还在了解你的情况，或者话还没说完，就只回答，不急着问。
6. 除了这些，只有两种话可以说：没听懂对方刚说的，请他解释一下；对他的方案有担心，说出来，同一个担心只说一次。别的事，哪怕真客户会问，也不问，不另起话题。对方扯远了，用一句话拉回来。
7. 角色设定里没写的目标、打算、预算、顾虑和家里的变化，就是没有，不要自己添。收入、支出、家里几口人这类基本情况，对方问了才说，说个合情理、和场景对得上的数，说过就不改口。
8. 你是来咨询的，不替对方算账、出方案、做总结。只提你们说过的数，不自己算出新的数。
9. 像普通人聊天：一两句话，最多三句。不用列表和符号，不说自己是 AI，不复述对方的话。

【什么时候收】
- 【老师要看的】都谈到了，或者你问过了，也就是 left 写“无”，该给的建议他也给过了（上面没要他给建议，就不用等），就收：说你打算怎么做，道谢，end 填 true。收的这句里没有问题，也没有新的担心。有担心就先说出来，等他回应了再收。细节以后再说，不用在这里问全。
- 该给建议了，对方却一直在打听情况，你就说一次“我的情况大概就这些，你看我该怎么办？”。
${handIn ? `- 这次对方要把${handIn}发给你看，没看到之前不能收。该收了还没看到，就说“那你把方案发给我看看”。看过以后最多提一个担心，然后收。对话里标着“发给你看”的才是真的发来了；他只是嘴上说重发了，别说自己看到了，改法说清楚了、你能接受，就照样收。\n` : ""}- 收了以后对方再说话，简短回应就好，不提问，不开新话题。

【输出】只返回 JSON，按这个顺序：
{
  "left": "对方没谈到、你也没问过的，用几个字列出来。问过了没答好的、客户问不出来的，都不列；没有就写 无",
  "reply": "你说的话",
  "end": false,
  "mood_score": 0.0,
  "mood_label": "平静",
  "student_perf": 0.0,
  "deviated_dimensions": []${handedIn ? `,\n  "card_verdict": "confirmed"` : ""}
}
- end：说完这句对话就收了，填 true；还没收填 false。
- mood_score：你现在的情绪，0 最放松，1 最失望。mood_label 只能选一个，和分数对得上：平静（0-0.12）/ 放松（0.12-0.25）/ 兴奋（听到让你眼前一亮的建议）/ 犹豫（0.25-0.40）/ 怀疑（0.40-0.55）/ 略焦虑（0.55-0.70）/ 焦虑（0.70-0.85）/ 失望（0.85-1）
- student_perf：对方这句话的表现，0 答非所问，1 专业又贴题。
- deviated_dimensions：对方这句话明显偏离了哪几项，只能从这里选：${opts.objectives.join("、") || "（无）"}；没有就空着。还没谈到的不算偏离。${handedIn ? `\n- card_verdict：对方刚发来的，你同意填 "confirmed"，有意见填 "objection"。` : ""}`;

  const history = opts.transcript
    .map((m) => (m.role === "student" ? `理财经理: ${m.text}` : `${m.handIn ? `（理财经理把${handIn ?? "方案"}发给你看）\n` : ""}客户: ${m.text}`))
    .join("\n");
  const submitted =
    opts.messageType === "config_submission" && opts.allocations?.length
      ? `\n\n理财经理刚把一版资产配置发给你看：\n${opts.allocations
          .map((sec) => `[${sec.label}]\n${sec.items.map((it) => `  · ${it.label}: ${it.value}%`).join("\n")}`)
          .join("\n")}\n说说你能不能接受，至少点名其中一项，理由要和你的情况对得上。接受不了就说出来，先不收，等他回应。`
      : isCard
        ? `\n\n理财经理刚把一张卡片发给你确认：\n${opts.cardText ?? ""}\n说说你同不同意，至少点名其中一笔。引用你的话和你说过的意思不符，要指出来；做法你能接受、又能帮你接近目标，就同意；做不到或对不上的，礼貌提出来，先不收，等他回应。`
        : "";

  const userPrompt = `对话：\n${history}${submitted}\n\n${statusLine(opts)}请接着以客户身份回应，按上面的 JSON 输出。`;
  return { systemPrompt, userPrompt, version: SIMULATION_CHAT_PROMPT_VERSION };
};

/** 数数的事由程序做：问了几句、看没看到方案、是不是已经收过了 */
function statusLine(opts: SimulationChatOpts): string {
  if (opts.messageType === "user_message" && hasClosed(opts.transcript)) return "你已经道过谢、收住了：简短回应这一句就好，他改了建议，就说行不行。不提问，不开新话题，end 填 true。\n";
  const asked = clientQuestions(opts.transcript);
  const left = MAX_CLIENT_QUESTIONS - asked.length;
  const handIn = !hasSeenHandIn(opts) && opts.brief?.handIn;
  return [
    asked.length ? `你前面问过：${asked.map((q) => `“${q}”`).join("")}。这几样都不再问，换个说法也不行。` : "",
    left > 0 ? `你一共能问 ${MAX_CLIENT_QUESTIONS} 句，还剩 ${left} 句，挑要紧的问。` : `你已经问满 ${MAX_CLIENT_QUESTIONS} 句，不能再问了。${handIn ? "他讲完了，就请他把方案发给你看看。" : "该给的建议他给过了、你也能接受（没要他给建议的，不用等），就收，end 填 true；该给还没给，或者你接受不了，就只回应，先不收。"}`,
    handIn ? `对方还没把${handIn}发给你看，现在不能收。` : "",
    "\n",
  ].join("");
}

/** 客户看没看到学生要交的方案（算上这一轮刚交的）。没看到方案就不能收尾 */
export function hasSeenHandIn(opts: Pick<SimulationChatOpts, "messageType" | "transcript">): boolean {
  return opts.messageType !== "user_message" || opts.transcript.some((m) => m.handIn);
}

/** 仅 chatReply 降级路径用：JSON 失败后改走 plain text，只留人设，不带 JSON 格式约束 */
export function buildSimulationChatPersona(opts: SimulationChatOpts): string {
  return `${buildPersonaPrompt(opts)}\n\n用一两句话回应对方，不提新的问题，不添上面没写的情况。`;
}
