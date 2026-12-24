import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";
import { aiGenerateJSON } from "@/lib/services/ai.service";
import { buildSimulationChatPrompt, hasSeenHandIn, type ClientBrief } from "@/lib/ai/prompts/simulation-chat";
import { buildTaskDraftFromContextPrompt } from "@/lib/ai/prompts/task-draft-from-context";
import { clientQuestions, hasClosed, questionsIn } from "@/lib/simulation/client-questions";
import { renderCardForClient } from "@/lib/student-card/spending";
import { STUDENTS, TASKS, type StudentKey, type TaskKey } from "@/lib/simulation/measure-cases";

/**
 * 只作测量、不合并：扮学生的 AI 和客户聊到底。
 * A = 改前，B = 第一份，C = 第一份 + 用现成「AI 生成配置」拟好的对话要求和人设（只给写得少的任务）。
 */
const MAX_TURNS = 20;
const newReply = z.object({ left: z.string().catch(""), reply: z.string().min(1), end: z.boolean().catch(false), card_verdict: z.string().optional().catch(undefined) });
const studentSay = z.object({ say: z.string(), finish: z.boolean().catch(false), send_plan: z.boolean().catch(false) });
const drafted = z.object({ simulation: z.object({ requirements: z.array(z.string()).default([]), simPersona: z.string().default("") }) });
type Drafted = z.infer<typeof drafted>["simulation"];
type Message = { role: "ai" | "student"; text: string; end?: boolean; handIn?: boolean; note?: Record<string, unknown> };
type MessageType = "user_message" | "config_submission" | "card_submission";
type Call = { settingsUserId: string; allowFallback: boolean; alreadyCounted: boolean };

export async function POST(request: NextRequest) {
  const guard = await requireRole(["teacher", "admin"]);
  if (guard.error) return guard.error;
  const userId = guard.session.user.id;
  const body = await request.json();
  const call = { settingsUserId: userId, allowFallback: false, alreadyCounted: true };
  try {
    if (body.action === "balance") {
      const res = await fetch("https://api.deepseek.com/user/balance", { headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` } });
      const json = await res.json().catch(() => ({}));
      const sum = (currency: string) => Number(json.balance_infos?.find((b: { currency: string }) => b.currency === currency)?.total_balance ?? 0);
      // 正式站也用这个账号。小跑实测一场不到一角，全跑大约三元。公开日志里不印余额
      return NextResponse.json({ status: res.status, enough: sum("CNY") + sum("USD") * 7 >= 20 });
    }
    if (body.action === "cost") {
      const sum = await prisma.aiRun.aggregate({ _sum: { costEstUSD: true, inputTokens: true, outputTokens: true }, _count: true });
      return NextResponse.json({ calls: sum._count, input: sum._sum.inputTokens, output: sum._sum.outputTokens, usd: Number(sum._sum.costEstUSD ?? 0) });
    }
    const task = TASKS[body.task as TaskKey];
    if (body.action === "draft") {
      const { course } = task;
      const p = buildTaskDraftFromContextPrompt({
        taskType: "simulation", courseName: course.title, courseDescription: course.description, chapterName: course.chapter, sectionName: course.section, taskName: task.taskName,
        teacherBrief: `场景已经定了：${task.scenario}\n开场白：${task.openingLine}\n评分标准：${task.rubric.map((r) => r.name).join("、")}`,
        sources: course.sources.map((s) => ({ fileName: s.title, summary: s.summary, conceptTags: s.conceptTags, text: s.summary })),
      });
      return NextResponse.json((await aiGenerateJSON("taskDraft", userId, p.systemPrompt, p.userPrompt, drafted, 2, call)).simulation);
    }
    return NextResponse.json(await dialogue(userId, body, call));
  } catch (error) {
    return NextResponse.json({ error: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
  }
}

async function dialogue(userId: string, body: { arm: "A" | "B" | "C"; task: TaskKey; student: StudentKey; drafted?: Drafted }, call: Call) {
  const task = TASKS[body.task];
  const objectives = task.rubric.map((r) => r.name);
  const messages: Message[] = [{ role: "ai", text: task.openingLine }];
  const capable = body.student === "好" || body.student === "漏";
  const { card } = task;
  const cardAnswer = card && (capable ? card.good : card.poor);
  const values = task.allocations && (capable ? task.allocations.good : task.allocations.poor);
  const handIn = card ? "消费优化卡" : task.allocations?.label;
  let sent = false;
  let stop = "说满了";

  const extra = body.arm === "C" ? body.drafted! : undefined;
  const brief: ClientBrief = {
    requirements: [...task.teacherGoals, ...(extra?.requirements ?? [])],
    criteria: task.rubric,
    taskDescription: task.requirements,
    course: [task.course.title, task.course.chapter, task.course.section].join(" · "),
    concepts: task.course.sources.flatMap((s) => s.conceptTags),
    handIn,
    account: card && `每月收入 ${card.config.monthlyIncome} 元，支出 ${card.config.monthlyExpense} 元，想做到每月结余 ${card.config.targetSurplus} 元；其中 ${card.config.items.map((it) => `${it.category} ${it.original} 元`).join("、")}。`,
  };
  const persona = extra?.simPersona ? task.systemPrompt.replace(/【核心人设】\n[\s\S]*?(?=\n\n【)/, () => `【核心人设】\n${extra.simPersona}`) : task.systemPrompt;

  const client = async (messageType: MessageType) => {
    const allocations = messageType === "config_submission" && task.allocations && values
      ? [{ label: task.allocations.label, items: task.allocations.items.map((label, i) => ({ label, value: values[i] })) }] : undefined;
    const cardText = messageType === "card_submission" && card ? renderCardForClient(card.config, cardAnswer!) : undefined;
    const transcript = messages.map(({ role, text, end, handIn }) => ({ role, text, end, handIn }));
    const mark = messageType === "user_message" ? {} : { handIn: true };
    const base = { scenario: task.scenario, objectives, messageType, allocations, cardText };
    const p = buildSimulationChatPrompt({ ...base, systemPrompt: persona, transcript, brief });
    const out = await aiGenerateJSON("simulation", userId, p.systemPrompt, p.userPrompt, newReply, 2, call);
    // 和 ai.service 的 finalizeChatReply 同一条规矩
    const end = (messageType === "user_message" && hasClosed(messages)) || (out.end && !questionsIn(out.reply).length && out.card_verdict !== "objection" && (!handIn || hasSeenHandIn({ messageType, transcript })));
    messages.push({ role: "ai", text: out.reply, ...mark, ...(end ? { end } : {}), note: { left: out.left, ...(out.end && !end ? { 想收没让收: true } : {}) } });
  };

  const knows = task.knows.map((k, i) => `- ${k}${body.student === "漏" && task.omits.includes(i) ? "（漏）" : ""}`).join("\n");
  const ended = () => messages.some((m) => m.end);
  while (messages.filter((m) => m.role === "student").length < MAX_TURNS) {
    const out = await aiGenerateJSON("studyBuddyReply", userId, `你在扮演一名中职金融专业的学生，正在做模拟咨询作业：你是理财经理，对面是客户。你只说理财经理这一方的话。

【任务】${task.taskName}。${task.requirements}
场景：${task.scenario}

【你会的】只能用这里的内容和客户说过的情况，不要超水平发挥
${knows}

【你是哪种学生】${STUDENTS[body.student]}

【怎么说】中文口语，一次一到三句。先回应客户刚说的。
${handIn ? `【发${handIn}】${sent ? "你已经发给客户看过了，send_plan 填 false。" : `讲完方案以后，或者客户请你发的时候，把 send_plan 填 true、say 留空，系统会把你填好的${handIn}直接发给客户看。只发一次。客户刚问了问题，要先回答完再发。`}\n` : ""}【什么时候交卷】客户说了结束的话（道谢、说没有别的问题了），或者你该说的都说完了、客户也没再问你问题，就把 finish 填 true，say 留空。客户还在问你，就要回答，不能交卷。

只返回 JSON：{"say":"你说的话","send_plan":false,"finish":false}`,
      `对话：\n${messages.map((m) => `${m.role === "student" ? "你（理财经理）" : "客户"}: ${m.text}`).join("\n")}\n\n轮到你了。`, studentSay, 2, { ...call, temperature: 0.4 });
    if (out.send_plan && handIn && !sent) {
      sent = true;
      if (out.say.trim()) {
        messages.push({ role: "student", text: out.say.trim() });
        await client("user_message");
      }
      await client(card ? "card_submission" : "config_submission");
      messages[messages.length - 1].note = { ...messages[messages.length - 1].note, 发了: handIn };
      continue;
    }
    if (out.finish || !out.say.trim()) { stop = ended() ? "客户先收" : "学生自己交卷"; break; }
    messages.push({ role: "student", text: out.say.trim() });
    await client("user_message");
  }
  return { stop, turns: messages.filter((m) => m.role === "student").length, asked: clientQuestions(messages).length, sent, messages };
}
