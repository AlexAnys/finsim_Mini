import type { ClientBrief } from "@/lib/ai/prompts/simulation-chat";
import { prisma } from "@/lib/db/prisma";
import { isFeaturePaused } from "@/lib/services/feature-flag.service";
import type { GradingTask } from "@/lib/services/task-version";
import { parseSpendingCardConfig, type SpendingCardConfig } from "@/lib/student-card/spending";

const MAX_CONCEPTS = 20;

/**
 * AI 客户要围着哪几条聊：现取现用，不生成、不存。老师改了评分标准或对话要求，客户当场跟着变。
 * 题目内容用学生这次发布的那一版（调用方传进来）；课程、章节和素材标签取现在的，只帮客户看懂要考什么。
 */
export async function loadClientBrief(taskInstanceId: string, task: GradingTask): Promise<ClientBrief> {
  const instance = await prisma.taskInstance.findUnique({
    where: { id: taskInstanceId },
    select: {
      chapterId: true,
      sectionId: true,
      course: { select: { courseTitle: true } },
      chapter: { select: { title: true } },
      section: { select: { title: true } },
    },
  });
  // 素材挂在小节上就取小节的，任务没放进小节时取这一章的；整门课的太杂，不取
  const place = instance?.sectionId ? { sectionId: instance.sectionId } : instance?.chapterId ? { chapterId: instance.chapterId } : null;
  const sources = place ? await prisma.courseKnowledgeSource.findMany({ where: { ...place, status: "ready" }, select: { conceptTags: true } }) : [];
  const config = task.simulationConfig;
  const card = parseSpendingCardConfig(config?.studentCard);
  const cardOpen = !!card && !(await isFeaturePaused("student_card"));
  return {
    requirements: (config?.dialogueRequirements ?? "").split("\n").map((line) => line.trim()).filter(Boolean),
    criteria: task.scoringCriteria.map(({ name, description }) => ({ name, description })),
    taskDescription: task.requirements,
    course: [instance?.course?.courseTitle, instance?.chapter?.title, instance?.section?.title].filter(Boolean).join(" · ") || undefined,
    concepts: [...new Set(sources.flatMap((s) => s.conceptTags))].slice(0, MAX_CONCEPTS),
    handIn: cardOpen ? "消费优化卡" : task.allocationSections?.some((s) => s.items.length) ? "资产配置" : undefined,
    account: card && cardOpen ? describeAccount(card) : undefined,
  };
}

function describeAccount(card: SpendingCardConfig): string {
  const items = card.items.filter((it) => it.category && it.original !== undefined).map((it) => `${it.category} ${it.original} 元`);
  return `每月收入 ${card.monthlyIncome} 元，支出 ${card.monthlyExpense} 元，想做到每月结余 ${card.targetSurplus} 元${items.length ? `；其中 ${items.join("、")}` : ""}。`;
}
