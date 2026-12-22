import type { Prisma, PrismaClient } from "@prisma/client";

// 批改的每个状态各放一份合成提交，打开种子库就能直接看到，不用先造数据。
// 一览表在 .claude/skills/verify/SKILL.md；多一种状态时，两处和 tests/seed-grading-states.test.ts 一起加。

const HOUR = 3_600_000;
const ANSWER = "客户 30 岁、单身、年薪 40 万。建议留 6 个月支出做应急金，其余按股票基金 50%、债券基金 30%、货币基金 20% 配置，并提醒净值会波动。";
const TALK = [
  { id: "T1", role: "ai", text: "你好，我有一些积蓄想做投资，但不太懂。" },
  { id: "T2", role: "student", text: "请问这笔钱几年内会用到？能接受多大的亏损？" },
  { id: "T3", role: "ai", text: "三年后孩子要留学，最好不要亏本金。" },
  { id: "T4", role: "student", text: "那建议先放大部分在债券基金和存款里，少量配置混合基金。" },
];

type TaskType = "subjective" | "simulation" | "quiz";
export interface SeedTask { scoringCriteria: Array<{ id: string; maxPoints: number }>; quizQuestions: Array<{ id: string; points: number }> }
export interface StateRow {
  taskType: TaskType;
  /** 0–3：张三、李四、王五、赵六 */
  student: number;
  state: string;
  row: Pick<Prisma.SubmissionUncheckedCreateInput, "status" | "score" | "maxScore" | "gradedAt" | "releasedAt" | "releaseSuppressedAt" | "reviewReason" | "deletedAt" | "submittedAt">;
  evaluation?: Prisma.InputJsonObject;
  /** 测验的作答：和逐题批改结果对得上，重新批改分数不变 */
  answers?: Array<{ questionId: string; selectedOptionIds: string[] }>;
}

function evaluate(taskType: TaskType, task: SeedTask, ratio: number) {
  if (taskType === "quiz") {
    const right = Math.round(task.quizQuestions.length * ratio);
    const quizBreakdown = task.quizQuestions.map((q, i) => ({ questionId: q.id, score: i < right ? q.points : 0, maxScore: q.points, correct: i < right, comment: i < right ? "回答正确" : "回答有误" }));
    const totalScore = quizBreakdown.reduce((sum, q) => sum + q.score, 0), maxScore = quizBreakdown.reduce((sum, q) => sum + q.maxScore, 0);
    return { totalScore, maxScore, feedback: `测验已完成，原始得分 ${totalScore}/${maxScore}`, quizBreakdown };
  }
  const quote = taskType === "simulation" ? TALK[3].text : ANSWER;
  const rubricBreakdown = task.scoringCriteria.map((c) => ({ criterionId: c.id, score: Math.round(c.maxPoints * ratio), maxScore: c.maxPoints, comment: "说清了配置理由，可以再补充风险提示。", evidence: [{ studentText: quote, comment: "作答原话" }] }));
  return { totalScore: rubricBreakdown.reduce((sum, c) => sum + c.score, 0), maxScore: rubricBreakdown.reduce((sum, c) => sum + c.maxScore, 0), feedback: "思路清楚，配置比例合理。", rubricBreakdown };
}

const RIGHT = "B", WRONG = "A";
const answered = (task: SeedTask, right: number) => task.quizQuestions.map((q, i) => ({ questionId: q.id, selectedOptionIds: [i < right ? RIGHT : WRONG] }));

const failed = (taskType: TaskType, task: SeedTask) => ({
  ...evaluate(taskType, task, 0), feedback: "AI 批改暂未完成，请重新批改或手动评分。", failureReason: "AI_TIMEOUT",
});

export function gradingStateRows(tasks: Record<TaskType, SeedTask>, now = new Date()): StateRow[] {
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
  const graded = (taskType: TaskType, ratio: number, more: StateRow["row"] | object = {}) => {
    const evaluation = evaluate(taskType, tasks[taskType], ratio);
    return { evaluation, ...(taskType === "quiz" && { answers: answered(tasks.quiz, Math.round(tasks.quiz.quizQuestions.length * ratio)) }), row: { status: "graded" as const, score: evaluation.totalScore, maxScore: evaluation.maxScore, submittedAt: ago(30), gradedAt: ago(29), ...more } };
  };
  const late = evaluate("quiz", tasks.quiz, 1);
  const lateScore = Math.round(late.totalScore * 80) / 100, cut = Math.round((late.totalScore - lateScore) * 100) / 100;
  return [
    { taskType: "subjective", student: 0, state: "已公布", ...graded("subjective", 0.85, { releasedAt: ago(20) }) },
    { taskType: "subjective", student: 1, state: "批改失败", row: { status: "failed", score: 0, maxScore: 100, submittedAt: ago(30) }, evaluation: failed("subjective", tasks.subjective) },
    { taskType: "subjective", student: 2, state: "批改中", row: { status: "grading", submittedAt: ago(0.02) } },
    { taskType: "subjective", student: 3, state: "已提交，等批改", row: { status: "submitted", submittedAt: ago(0.01) } },
    { taskType: "simulation", student: 0, state: "公布后又撤回", ...graded("simulation", 0.7, { releaseSuppressedAt: ago(10) }) },
    { taskType: "simulation", student: 1, state: "需复核，先不出分", ...graded("simulation", 0.6, { reviewReason: "对话里有 1 处与系统记录不符", score: null }) },
    { taskType: "simulation", student: 2, state: "已出分，未公布", ...graded("simulation", 0.75) },
    { taskType: "simulation", student: 3, state: "已公布", ...graded("simulation", 0.95, { releasedAt: ago(20) }) },
    { taskType: "quiz", student: 0, state: "已公布，有错题", ...graded("quiz", 0.5, { releasedAt: ago(20) }) },
    { taskType: "quiz", student: 1, state: "迟交已扣 20%，未公布", answers: answered(tasks.quiz, tasks.quiz.quizQuestions.length), row: { status: "graded", score: lateScore, maxScore: late.maxScore, submittedAt: ago(1), gradedAt: ago(1) },
      evaluation: { ...late, totalScore: lateScore, feedback: `${late.feedback}\n已应用迟交扣分 20%，原始得分 ${late.totalScore}，扣除 ${cut} 分，最终得分 ${lateScore}。`,
        latePenalty: { applied: true, rate: 0.2, originalScore: late.totalScore, penaltyAmount: cut, adjustedScore: lateScore, label: "迟交扣分" } } },
    { taskType: "quiz", student: 2, state: "批改失败", answers: answered(tasks.quiz, 2), row: { status: "failed", score: 0, maxScore: late.maxScore, submittedAt: ago(30) }, evaluation: failed("quiz", tasks.quiz) },
    { taskType: "quiz", student: 3, state: "老师删掉的", ...graded("quiz", 1, { deletedAt: ago(5) }) },
  ];
}

const TITLES: Record<TaskType, string> = { subjective: "批改状态样例：主观题", simulation: "批改状态样例：模拟对话", quiz: "批改状态样例：测验" };
const CRITERIA = { create: [{ name: "方案设计", maxPoints: 60, order: 0 }, { name: "风险提示", maxPoints: 40, order: 1 }] };
const CONFIG: Record<TaskType, Partial<Prisma.TaskCreateInput>> = {
  subjective: { subjectiveConfig: { create: { prompt: "为一位 30 岁的工程师设计一份投资组合，说明理由和风险。", allowTextAnswer: true } }, scoringCriteria: CRITERIA },
  simulation: { simulationConfig: { create: { scenario: "你是王女士，45 岁，想为孩子留学存钱，不想亏本金。", openingLine: TALK[0].text } }, scoringCriteria: CRITERIA },
  quiz: { quizConfig: { create: { mode: "fixed", showCorrectAnswer: true } }, quizQuestions: { create: ["基金", "股票", "债券", "存款"].map((name, order) => ({
    type: "single_choice" as const, prompt: `${name}一定不会亏损，对吗？`, options: [{ id: WRONG, text: "对" }, { id: RIGHT, text: "不对" }], correctOptionIds: [RIGHT], points: 5, order })) } },
};

/** 放在单独的课程里、由老师二负责：老师一的仪表盘数字要给对账测试用，不能混进样例。 */
export async function seedGradingStates(prisma: PrismaClient, ids: { teacherId: string; classId: string; studentIds: string[] }) {
  const now = new Date();
  const course = await prisma.course.create({ data: { courseTitle: "批改状态样例", classId: ids.classId, classes: { create: { classId: ids.classId } }, createdBy: ids.teacherId } });
  const tasks = {} as Record<TaskType, SeedTask & { id: string }>;
  const instances = {} as Record<TaskType, string>;
  for (const taskType of ["subjective", "simulation", "quiz"] as const) {
    const task = await prisma.task.create({
      data: { taskName: TITLES[taskType], taskType, creator: { connect: { id: ids.teacherId } }, ...CONFIG[taskType] } as Prisma.TaskCreateInput,
      select: { id: true, scoringCriteria: { select: { id: true, maxPoints: true }, orderBy: { order: "asc" } }, quizQuestions: { select: { id: true, points: true }, orderBy: { order: "asc" } } },
    });
    // 已截止：不占学生待办，迟交的那份也说得通
    const instance = await prisma.taskInstance.create({ data: { taskId: task.id, courseId: course.id, classId: ids.classId, title: TITLES[taskType], taskType, status: "published",
      groupIds: [], releaseMode: "manual", dueAt: new Date(now.getTime() - 2 * HOUR), publishedAt: new Date(now.getTime() - 72 * HOUR), slot: "post", createdBy: ids.teacherId } });
    tasks[taskType] = task;
    instances[taskType] = instance.id;
  }
  const rows = gradingStateRows(tasks, now);
  for (const { taskType, student, row, evaluation, answers } of rows) {
    const graded = evaluation === undefined ? {} : { evaluation };
    await prisma.submission.create({ data: {
      ...row, taskId: tasks[taskType].id, taskInstanceId: instances[taskType], taskType, studentId: ids.studentIds[student],
      ...(row.deletedAt ? { deletedBy: ids.teacherId } : {}),
      ...(taskType === "subjective" ? { subjectiveSubmission: { create: { textAnswer: ANSWER, ...graded } } }
        : taskType === "simulation" ? { simulationSubmission: { create: { transcript: TALK, ...graded } } }
          : { quizSubmission: { create: { answers: answers ?? [], ...graded } } }),
    } });
  }
  return rows.length;
}
