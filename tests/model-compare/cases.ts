import { buildTaskDraftFromContextPrompt } from "@/lib/ai/prompts/task-draft-from-context";
import { buildCourseKnowledgeSummaryPrompt } from "@/lib/ai/prompts/course-knowledge-summary";
import { buildCourseOutlinePrompt } from "@/lib/ai/prompts/course-outline";
import { buildTaskDraftQuizPrompt } from "@/lib/ai/prompts/task-draft-quiz";
import { buildTaskDraftSubjectivePrompt } from "@/lib/ai/prompts/task-draft-subjective";
import { buildInsightsAggregatePrompt } from "@/lib/ai/prompts/insights-aggregate";
import { buildScopeInsightsAdvicePrompt, buildScopeInsightsDiagnosisPrompt } from "@/lib/ai/prompts/scope-insights";
import { buildWeeklyInsightPrompt } from "@/lib/ai/prompts/weekly-insight";
import { buildWorkAssistantPrompt } from "@/lib/ai/prompts/work-assistant";

/** 只作测量：给 8 个用 Pro 的功能各编几份材料，提示词用网站自己的写法。没有真实师生内容。 */
export interface ModelCase { id: string; feature: string; maxRetries: number; maxOutputTokens?: number; systemPrompt: string; userPrompt: string }
const make = (id: string, feature: string, maxRetries: number, built: { systemPrompt: string; userPrompt: string }, maxOutputTokens?: number): ModelCase =>
  ({ id, feature, maxRetries, maxOutputTokens, systemPrompt: built.systemPrompt, userPrompt: built.userPrompt });

const LOAN = `个人消费贷款基础（讲义节选）
一、消费贷款是银行向个人发放的、用于购买耐用消费品或支付教育、旅游、装修等费用的贷款，不得用于购房首付、炒股或投资理财。
二、常见还款方式：等额本息每月还款额相同，前期利息占比高；等额本金每月偿还本金相同，月供逐月减少，总利息较少；先息后本前期只还利息，到期一次还本，到期压力大。
三、年化利率的比较：看到「日利率万分之五」，年化约为 0.05%×365＝18.25%；看到「月费率 0.6%」的 12 期分期，因为本金逐月减少，实际年化约为 13% 左右，不能简单用 0.6%×12＝7.2%。
四、办理流程：提出申请，提交身份证明、收入证明和用途证明；银行查询征信、评估还款能力；签订合同；受托支付给商家；按期还款。
五、还款能力：一般要求每月全部债务还款不超过月收入的 50%。
六、风险提示：逾期会产生罚息并记入征信；不要用新贷还旧贷；不把额度借给他人；警惕「先交保证金再放款」的骗局。
七、柜台沟通要点：先问用途和收入，再说利率和总利息；要说清年化利率、违约后果、提前还款有没有费用；不能承诺「一定能批」。`;
const INSURANCE = `家庭保险规划（讲义节选）
一、先保障后理财，先大人后孩子：家里挣钱最多的人最需要保障。
二、四类基础险种：意外险（保费低、保额高，保意外伤残和身故）、医疗险（报销住院费用，常有 1 万元免赔额）、重疾险（确诊合同约定的疾病一次性给付，弥补收入损失）、定期寿险（约定期限内身故给付，适合有房贷、有孩子的家庭）。
三、保额参考：定期寿险保额一般覆盖未还房贷加 5 年家庭支出；重疾险保额一般为 3 到 5 年年收入；保费支出控制在家庭年收入的 5% 到 10%。
四、健康告知：投保时要如实回答健康问题，隐瞒可能被拒赔。
五、等待期：医疗险常见 30 天，重疾险常见 90 到 180 天，等待期内出险一般不赔。
六、犹豫期：长期险一般有 15 天，期内退保可以退回保费。
七、案例：王先生 35 岁，年收入 18 万，妻子年收入 7 万，孩子 4 岁，房贷还剩 60 万，家庭年支出 12 万，目前只有社保。`;
const SOURCES = (text: string, fileName: string) => [{ fileName, summary: null, conceptTags: [], text }];
const context = { courseDescription: "面向中职金融事务专业二年级，每周 4 课时，学生数学基础一般。", sectionName: "" };

const NAMES = ["林小满", "周子轩", "陈雨桐", "吴浩然", "郑可欣", "何俊杰", "孙一诺", "马思远", "朱佳怡", "胡文博", "高梓涵", "罗天佑"];
const FEEDBACK: Array<[number, string]> = [
  [62, "能说出等额本息和等额本金的名称，但把总利息较少的说成等额本息；没有问客户贷款用途。"],
  [48, "直接推荐先息后本，没有提醒到期一次还本的压力；把月费率 0.6% 乘 12 当成年化利率。"],
  [85, "先问清用途和月收入，再比较两种还款方式，讲清了年化利率；提前还款费用没有提到。"],
  [55, "把月费率直接乘 12 当成年化利率，告诉客户「才 7.2%」；没有说明逾期会影响征信。"],
  [71, "还款方式讲得清楚，但没有核对每月还款占收入的比例。"],
  [39, "开场就承诺「一定能批下来」，没有询问收入；利率说错。"],
  [90, "需求了解完整，算出月供占收入 32%，说明了逾期后果，表达有礼貌。"],
  [58, "没有问贷款用途；把额度建议借给朋友周转，存在合规问题。"],
  [66, "利率换算正确，但用词太专业，客户两次表示听不懂，没有换说法。"],
  [51, "把月费率乘 12 当成年化；没有计算还款占收入的比例。"],
  [77, "比较了三种还款方式的总利息，漏了先息后本的到期压力。"],
  [60, "没有核实收入证明；还款能力只说「应该没问题」，没有数字。"],
];
const rows = NAMES.map((studentName, i) => ({ submissionId: `s-${String(i + 1).padStart(3, "0")}`, studentName, score: FEEDBACK[i][0], feedback: FEEDBACK[i][1] }));
const lowSamples = [
  { index: 1, criterion: "需求了解", studentCount: 5, samples: [
    { studentName: "周子轩", score: 30, comment: "没有问用途和收入就推荐产品", transcriptExcerpt: "学生：您可以办先息后本，每个月只还一点点。" },
    { studentName: "何俊杰", score: 20, comment: "开场就承诺能批", transcriptExcerpt: "学生：您放心，一定能批下来。" },
    { studentName: "孙一诺", score: 55, comment: "没有核实收入", transcriptExcerpt: "学生：您的收入应该没问题吧。" }] },
  { index: 2, criterion: "利率说明", studentCount: 4, samples: [
    { studentName: "周子轩", score: 35, comment: "月费率乘 12 当年化", transcriptExcerpt: "学生：0.6% 乘 12，一年才 7.2%。" },
    { studentName: "胡文博", score: 40, comment: "同样的换算错误", transcriptExcerpt: "学生：一年下来 7.2% 的利息，很低的。" }] },
  { index: 3, criterion: "风险提示", studentCount: 3, samples: [
    { studentName: "吴浩然", score: 45, comment: "没说逾期后果", transcriptExcerpt: "学生：晚几天还也没关系。" },
    { studentName: "马思远", score: 25, comment: "建议把额度借给朋友", transcriptExcerpt: "学生：额度用不完可以先借给朋友周转。" }] },
];
const advice = {
  scope: { courseTitle: "个人贷款业务", classCount: 2 },
  kpis: { completionRate: 0.82, avgNormalizedScore: 63.5, pendingReleaseCount: 6, riskChapterCount: 1, riskStudentCount: 5, assignedStudents: 78, submittedStudents: 64, gradedStudents: 58 },
  commonIssues: [
    { title: "费率换算错误", description: "把月费率乘 12 当成年化利率", relatedCriterion: "利率说明", frequency: 21 },
    { title: "跳过需求了解", description: "没问用途和收入就推荐产品", relatedCriterion: "需求了解", frequency: 17 }],
  studyBuddyTopQuestions: [{ section: "2.3 还款方式", questions: [{ text: "等额本息和等额本金哪个划算？", count: 14 }, { text: "提前还款要不要交钱？", count: 6 }] }],
  riskChapters: [{ title: "第二章 利率与还款", completionRate: 0.61, avgNormalizedScore: 52.4, instanceCount: 3 }],
  studentInterventionsTop: [
    { name: "何俊杰", class: "金融 2 班", reason: "low_score", score: 39 }, { name: "周子轩", class: "金融 1 班", reason: "low_score", score: 48 },
    { name: "许静", class: "金融 2 班", reason: "not_submitted", score: null }, { name: "胡文博", class: "金融 1 班", reason: "declining", score: 51 }],
};
const weekly = (full: boolean) => ({
  windowStart: new Date("2026-03-02T00:00:00+08:00"), windowEnd: new Date("2026-03-08T23:59:59+08:00"),
  submissions: (full ? rows : rows.slice(0, 3)).map((row, i) => ({
    ...row, studentId: `u-${i + 1}`, classId: i % 2 ? "c-2" : "c-1", className: i % 2 ? "金融 2 班" : "金融 1 班", courseId: "k-1", courseTitle: "个人贷款业务",
    chapterTitle: "第二章 利率与还款", sectionTitle: "2.3 还款方式", taskName: "消费贷款柜台咨询", taskType: "simulation", maxScore: 100, conceptTags: i % 3 ? ["年化利率"] : ["还款方式", "合规"],
  })),
  statistics: full ? { classes: [{ classId: "c-1", className: "金融 1 班", submitted: 32, avg: 66.1 }, { classId: "c-2", className: "金融 2 班", submitted: 32, avg: 60.8 }], concepts: [{ tag: "年化利率", relatedSubmissions: 41, lowScoreShare: 0.46 }] } : {},
  upcomingSlots: [
    { scheduleSlotId: "slot-11", courseId: "k-1", courseTitle: "个人贷款业务", date: "2026-03-10", weekday: "周二", time: "08:00-09:35", classroom: "实训楼 302", className: "金融 1 班" },
    { scheduleSlotId: "slot-12", courseId: "k-1", courseTitle: "个人贷款业务", date: "2026-03-12", weekday: "周四", time: "10:00-11:35", classroom: "实训楼 302", className: "金融 2 班" },
    ...(full ? [{ scheduleSlotId: "slot-13", courseId: "k-2", courseTitle: "保险实务", date: "2026-03-11", weekday: "周三", time: "14:00-15:35", classroom: null, className: "金融 1 班" }] : []),
  ],
});
const LESSON = `课题：等额本息与等额本金（1 课时，45 分钟）
教学目标：掌握两种还款方式。
过程：1. 导入：问学生家里有没有贷款。2. 讲授两种还款方式的定义和公式。3. 做两道计算题。4. 小结，布置作业。
作业：背公式。`;
const LESSON_TWO = `课题：如何识别非法集资（2 课时）
教学目标：了解非法集资的特征。
过程：1. 播放新闻视频。2. 老师讲四个特征：未经批准、公开宣传、承诺保本高息、向不特定对象吸收资金。3. 学生讨论。4. 总结。
作业：写 200 字感想。`;
const EXAM = `【试卷】1.（单选，4 分）下列哪种还款方式总利息最少？A 等额本息 B 等额本金 C 先息后本 D 都一样
2.（判断，4 分）月费率 0.5% 的 12 期分期，实际年化利率就是 6%。
3.（计算，12 分）小王借款 12000 元，分 12 期等额本金还款，月利率 0.5%。求第 1 个月和第 2 个月的还款额。
4.（简答，10 分）说出办理消费贷款时银行要核实的三项内容，并说明原因。

【学生甲】1. B  2. 对  3. 每月本金 1000 元；第 1 个月利息 12000×0.5%＝60，还 1060 元；第 2 个月利息 11000×0.5%＝55，还 1055 元。 4. 身份、收入、用途。因为要确认是本人、还得起、钱没有用去炒股。
【学生乙】1. A  2. 错，因为本金在减少，实际更高。 3. 12000÷12＝1000，利息 60，每个月都还 1060 元。 4. 看收入，看征信。`;
const EXAM_FIELDS = { standardAnswer: "1. B；2. 错；3. 第 1 个月 1060 元，第 2 个月 1055 元；4. 身份、收入（或征信、还款能力）、贷款用途，各说出原因。", gradingCriteria: "第 3 题：本金 4 分，两个月各 4 分；第 4 题：三项各 2 分，原因共 4 分。", fullScore: "30" };
const EXAM_TWO = `【题目】请为月入 8000 元、房贷月供 2500 元的张女士判断：能不能再办一笔月供 2000 元的消费贷款？写出计算和理由。（20 分）
【学生丙】张女士每月要还 2500＋2000＝4500 元，4500÷8000＝56.25%，超过 50%，所以不建议办，可以把期限拉长，让月供降到 1500 元以内。
【学生丁】可以办，因为 8000－4500 还剩 3500 元，够生活了。`;
const assistant = (toolKey: "lessonPolish" | "ideologyMining" | "examCheck", materialText: string, teacherRequest: string, extraFields: Record<string, string> = {}) =>
  buildWorkAssistantPrompt({ toolKey, materialText, teacherRequest, outputStyle: "structured", strictness: "balanced", extraFields, fileReports: [] });
const BRIEF = "学生容易把月费率乘 12 当成年化利率，希望重点练这个。";

export const MODEL_CASES: readonly ModelCase[] = [
  make("素材出测验", "taskDraft", 1, buildTaskDraftFromContextPrompt({ ...context, taskType: "quiz", courseName: "个人贷款业务", chapterName: "第二章 利率与还款", teacherBrief: BRIEF + "出 8 道题，单选、多选、判断、简答都要有。", sources: SOURCES(LOAN, "消费贷款讲义.docx") })),
  make("素材出主观题", "taskDraft", 1, buildTaskDraftFromContextPrompt({ ...context, taskType: "subjective", courseName: "保险实务", chapterName: "第三章 家庭保险规划", teacherBrief: "用讲义里的王先生案例，让学生写一份保险配置建议。", sources: SOURCES(INSURANCE, "家庭保险规划.docx") })),
  make("素材出模拟对话", "taskDraft", 1, buildTaskDraftFromContextPrompt({ ...context, taskType: "simulation", courseName: "个人贷款业务", chapterName: "第二章 利率与还款", teacherBrief: "客户是想装修的上班族，会追问「月费率 0.6% 是不是一年才 7.2%」。", sources: SOURCES(LOAN, "消费贷款讲义.docx") })),
  make("素材摘要", "taskDraft", 1, buildCourseKnowledgeSummaryPrompt({ fileName: "家庭保险规划.docx", extractedText: INSURANCE })),
  make("素材出课程目录", "taskDraft", 1, buildCourseOutlinePrompt({ fileName: "消费贷款与保险.docx", extractedText: `${LOAN}\n\n${INSURANCE}`, compact: false }), 16384),
  make("出题一", "quizDraft", 2, buildTaskDraftQuizPrompt({ courseName: "个人贷款业务", chapterName: "利率与还款", prompt: BRIEF })),
  make("出题二", "quizDraft", 2, buildTaskDraftQuizPrompt({ courseName: "证券投资基础", chapterName: "基金的种类和风险" })),
  make("主观题一", "subjectiveDraft", 2, buildTaskDraftSubjectivePrompt({ courseName: "个人理财", chapterName: "应急金和储蓄计划", prompt: "给中职二年级，数字要好算。" })),
  make("主观题二", "subjectiveDraft", 2, buildTaskDraftSubjectivePrompt({ courseName: "保险实务", chapterName: "健康告知与理赔" })),
  make("单个任务洞察", "insights", 2, buildInsightsAggregatePrompt({ instanceTitle: "消费贷款柜台咨询", taskType: "simulation", evaluations: rows })),
  make("低分归纳", "insights", 1, buildScopeInsightsDiagnosisPrompt({ llmInputJson: JSON.stringify(lowSamples, null, 2) })),
  make("教学建议", "insights", 1, buildScopeInsightsAdvicePrompt({ promptInputJson: JSON.stringify(advice, null, 2) })),
  make("周洞察数据多", "weeklyInsight", 2, buildWeeklyInsightPrompt(weekly(true))),
  make("周洞察数据少", "weeklyInsight", 2, buildWeeklyInsightPrompt(weekly(false))),
  make("教案一", "lessonPolish", 1, assistant("lessonPolish", LESSON, "学生怕公式，想多一点活动。", { lessonHours: "1 课时", educationStage: "中职二年级", studentFoundation: "数学基础弱" })),
  make("教案二", "lessonPolish", 1, assistant("lessonPolish", LESSON_TWO, "", { lessonHours: "2 课时", educationStage: "高职一年级" })),
  make("思政一", "ideologyMining", 1, assistant("ideologyMining", LOAN, "不要喊口号。", { majorDirection: "金融事务", educationStage: "中职" })),
  make("思政二", "ideologyMining", 1, assistant("ideologyMining", INSURANCE, "", { majorDirection: "保险", educationStage: "高职" })),
  make("改卷一", "examCheck", 1, assistant("examCheck", EXAM, "", EXAM_FIELDS)),
  make("改卷二", "examCheck", 1, assistant("examCheck", EXAM_TWO, "没有标准答案，请按「每月全部债务不超过收入 50%」来判断。", { fullScore: "20" })),
];
