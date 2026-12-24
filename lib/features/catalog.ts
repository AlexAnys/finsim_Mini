/**
 * 功能目录：全站每个功能登记一次，是「有哪些功能、在哪、算不算用起来了」的唯一来源。
 *
 * - 使用记录自动生成：页面功能按地址（routes）在打开时自动记一次；页面里的标签、弹窗等
 *   用 <FeatureOpen feature="key" /> 或按钮上的 data-usage="key:action" 记录。
 *   只记谁在什么时候用了哪个功能，不记作答、对话等内容。
 * - 新增页面或功能必须在这里登记：tests/feature-catalog.test.ts 会检查每个页面都有归属、
 *   代码里用到的 key 都登记过、登记成页面内的功能确实有记录点。
 * - 入口也从这里生成：侧边栏、课程页标签、顶栏 AI 按钮按 entries 排出来（lib/features/entries.ts），
 *   带试做开关（flag）的功能，开关对这个人没打开就不显示入口。
 * - key 一旦上线不再改名（UsageEvent.feature 用它）；试做功能的 key 与 registry.ts 相同。
 * 说明见 agent_docs/feature-catalog.md。
 */

import type { AIFeature } from "@/lib/types";

export type CatalogRole = "student" | "teacher" | "admin";
/** core 核心（下线要产品负责人审批）；standard 普通（下线前告诉他）；experiment 试做（到期没人用就关） */
export type FeatureTier = "core" | "standard" | "experiment";
export type FeatureArea = "teacher" | "student" | "shared" | "admin";

/** 入口位置：侧边栏、顶栏 AI 按钮、老师课程页标签、学生课程页标签 */
export type EntryPlace = "sidebar" | "topbar" | "teacher_course_tab" | "student_course_tab";

export interface FeatureEntry {
  place: EntryPlace;
  /** 入口上的字（可以比功能名短） */
  label: string;
  /** 同一位置里从小到大排 */
  order: number;
  /** 课程页标签的值（?tab= 用它）；侧边栏和顶栏用功能的第一个地址 */
  tab?: string;
  /** 侧边栏：这些地址下也高亮这一项 */
  alsoActiveFor?: readonly string[];
}

export interface CatalogFeature {
  /** 稳定 id，小写加下划线 */
  key: string;
  name: string;
  area: FeatureArea;
  tier: FeatureTier;
  /** 一句话说明 */
  summary: string;
  /** 怎样算「用起来了」，给功能评审看 */
  usedWhen: string;
  /** 谁会用；记录时只收这些角色 */
  roles: readonly CatalogRole[];
  /** 打开这些地址即记一次「打开」（[id] 匹配任意一段）。同一地址按目录顺序取第一个角色匹配的功能。 */
  routes?: readonly string[];
  /** 页面里的功能（标签、弹窗、面板）：所在页面，只用于检查每个页面都有归属 */
  hostPages?: readonly string[];
  /** 「打开」以外要记的动作及中文名（按钮上 data-usage="key:动作"） */
  actions?: Readonly<Record<string, string>>;
  /** 只由服务端在操作成功后记录的动作（交卷、发布、催交）：浏览器上报这些一律不收，免得记下没发生的事 */
  serverActions?: readonly string[];
  /** 这个功能会调用的 AI 用途（AiRun.feature），评审时对照 AI 费用 */
  ai?: readonly AIFeature[];
  /** 试做功能开关（lib/features/registry.ts），使用记录由功能自己按登记的动作写；开关没打开时入口不显示 */
  flag?: string;
  /** 这个功能在哪些地方有入口 */
  entries?: readonly FeatureEntry[];
}

const T = ["teacher", "admin"] as const;
const S = ["student"] as const;
const ALL = ["student", "teacher", "admin"] as const;
const A = ["admin"] as const;

export const CATALOG = [
  // ---------- 老师 ----------
  { key: "teacher_dashboard", name: "老师仪表盘", area: "teacher", tier: "core", roles: T,
    summary: "今天要做的事：待批改、待公布、近期任务和本周提交。",
    usedWhen: "打开仪表盘。", routes: ["/teacher/dashboard"],
    entries: [{ place: "sidebar", label: "仪表盘", order: 10 }] },
  { key: "review_release", name: "需审核与一键公布", area: "teacher", tier: "core", roles: T,
    summary: "仪表盘「需审核」里按任务列出已批改未公布的成绩，确认份数后一起公布。",
    usedWhen: "打开需审核清单并公布过成绩。", hostPages: ["/teacher/dashboard"],
    actions: { release: "一键公布" } },
  { key: "weekly_insight", name: "本周洞察", area: "teacher", tier: "standard", roles: T,
    summary: "仪表盘上 AI 汇总的本周学情和建议。",
    usedWhen: "打开本周洞察。", hostPages: ["/teacher/dashboard"], ai: ["weeklyInsight"] },
  { key: "teacher_courses", name: "课程管理", area: "teacher", tier: "core", roles: T,
    summary: "老师的课程列表，新建和进入课程。",
    usedWhen: "打开课程列表。", routes: ["/teacher/courses"],
    entries: [{ place: "sidebar", label: "课程管理", order: 20 }] },
  { key: "course_structure", name: "课程结构编辑", area: "teacher", tier: "core", roles: T,
    summary: "课程的章节、小节和任务安排。",
    usedWhen: "打开一门课程。", routes: ["/teacher/courses/[id]"],
    entries: [{ place: "teacher_course_tab", label: "课程结构", order: 10, tab: "structure" }] },
  { key: "task_wizard", name: "新建任务", area: "teacher", tier: "core", roles: T,
    summary: "在课程里按步骤创建测验、主观题或模拟对话任务。",
    usedWhen: "打开新建任务。", hostPages: ["/teacher/courses/[id]"] },
  { key: "publish_task", name: "发布任务", area: "teacher", tier: "core", roles: T,
    summary: "把任务发布给班级，学生收到站内通知。",
    usedWhen: "发布过任务（服务端在发布成功后记录）。", hostPages: ["/teacher/courses/[id]", "/teacher/tasks/[id]"],
    actions: { publish: "发布" }, serverActions: ["publish"] },
  { key: "ai_task_draft", name: "AI 出题", area: "teacher", tier: "standard", roles: T,
    summary: "根据课程资料让 AI 起草题目或任务，老师修改后再用。",
    usedWhen: "打开 AI 出题或 AI 草稿。", routes: ["/teacher/tasks/drafts/[id]"],
    hostPages: ["/teacher/courses/[id]"], ai: ["taskDraft", "quizDraft", "subjectiveDraft"] },
  { key: "course_published_tasks", name: "课程里的已发布任务", area: "teacher", tier: "standard", roles: T,
    summary: "课程详情里的「已发布的任务」标签。",
    usedWhen: "打开这个标签。", hostPages: ["/teacher/courses/[id]"],
    entries: [{ place: "teacher_course_tab", label: "已发布的任务", order: 20, tab: "instances" }] },
  { key: "course_context", name: "教学上下文", area: "teacher", tier: "standard", roles: T,
    summary: "上传课程资料、导入大纲，供 AI 出题和答疑参考。",
    usedWhen: "打开教学上下文标签。", hostPages: ["/teacher/courses/[id]"], ai: ["importParse"],
    entries: [{ place: "teacher_course_tab", label: "教学上下文", order: 30, tab: "contexts" }] },
  { key: "course_buddy_questions", name: "课程里的学习伙伴提问", area: "teacher", tier: "standard", roles: T,
    summary: "这门课学生问学习伙伴的问题和 AI 归纳。",
    usedWhen: "打开这个标签。", hostPages: ["/teacher/courses/[id]"], ai: ["studyBuddySummary"],
    entries: [{ place: "teacher_course_tab", label: "学习伙伴提问", order: 40, tab: "studybuddy" }] },
  { key: "course_analytics", name: "课程数据分析", area: "teacher", tier: "standard", roles: T,
    summary: "课程详情里的「数据分析」标签。",
    usedWhen: "打开这个标签。", hostPages: ["/teacher/courses/[id]"],
    entries: [{ place: "teacher_course_tab", label: "数据分析", order: 50, tab: "analytics" }] },
  { key: "announcements", name: "公告管理", area: "teacher", tier: "standard", roles: T,
    summary: "发布和管理课程公告。",
    usedWhen: "打开公告管理。", routes: ["/teacher/announcements"], hostPages: ["/teacher/courses/[id]"],
    entries: [{ place: "teacher_course_tab", label: "公告管理", order: 60, tab: "announcements" }] },
  { key: "teacher_tasks", name: "任务", area: "teacher", tier: "core", roles: T,
    summary: "我建的任务和已发布的任务，能跨课程看。",
    usedWhen: "打开任务页。", routes: ["/teacher/tasks"],
    entries: [{ place: "sidebar", label: "任务", order: 30, alsoActiveFor: ["/teacher/instances"] }] },
  { key: "task_editor", name: "任务编辑", area: "teacher", tier: "core", roles: T,
    summary: "查看一个任务的题目、评分标准和设置，还没发布的能改。",
    usedWhen: "打开一个任务。", routes: ["/teacher/tasks/[id]"] },
  { key: "task_overview", name: "已发布任务详情", area: "teacher", tier: "core", roles: T,
    summary: "一个已发布任务的总览：提交进度、截止时间、催交。",
    usedWhen: "打开一个已发布任务。", routes: ["/teacher/instances/[id]"] },
  { key: "grading", name: "批改与公布", area: "teacher", tier: "core", roles: T,
    summary: "看每份提交和 AI 评分，改分、写评语、公布成绩。",
    usedWhen: "打开提交列表或批改某份提交。", hostPages: ["/teacher/instances/[id]"],
    ai: ["evaluation", "quizGrade", "subjectiveGrade"] },
  { key: "remind", name: "催交", area: "teacher", tier: "standard", roles: T,
    summary: "给还没交的学生发站内提醒。",
    usedWhen: "催交过（服务端在发出提醒后记录）。", hostPages: ["/teacher/instances/[id]"], actions: { send: "催交" }, serverActions: ["send"] },
  { key: "task_contexts", name: "任务上下文", area: "teacher", tier: "standard", roles: T,
    summary: "已发布任务详情里的「上下文」标签。",
    usedWhen: "打开这个标签。", hostPages: ["/teacher/instances/[id]"] },
  { key: "task_ai_insights", name: "任务 AI 洞察", area: "teacher", tier: "standard", roles: T,
    summary: "AI 汇总一个任务里学生的共性问题和亮点。",
    usedWhen: "打开 AI 洞察标签。", hostPages: ["/teacher/instances/[id]"], ai: ["insights"] },
  { key: "task_analytics", name: "任务数据分析", area: "teacher", tier: "standard", roles: T,
    summary: "一个任务的分数分布、各维度得分、每份提交的评语。",
    usedWhen: "打开数据分析标签。", hostPages: ["/teacher/instances/[id]"] },
  { key: "task_preview", name: "老师预览任务", area: "teacher", tier: "standard", roles: T,
    summary: "以学生视角预览测验、主观题或模拟对话。",
    usedWhen: "打开预览。", routes: ["/sim/[id]", "/tasks/[id]"] },
  { key: "analytics_insights", name: "数据洞察", area: "teacher", tier: "core", roles: T,
    summary: "整门课的成绩、风险学生和 AI 教学建议。",
    usedWhen: "打开数据洞察。", routes: ["/teacher/analytics-v2"], ai: ["insights"],
    entries: [{ place: "sidebar", label: "数据洞察", order: 40 }] },
  { key: "student_questions", name: "学生提问", area: "teacher", tier: "standard", roles: T,
    summary: "数据洞察里的「学生提问」，看所有课程学生问学习伙伴的问题。",
    usedWhen: "打开学生提问。", hostPages: ["/teacher/analytics-v2"] },
  { key: "teacher_schedule", name: "课表管理", area: "teacher", tier: "standard", roles: T,
    summary: "老师的上课时间和任务截止日历。",
    usedWhen: "打开课表管理。", routes: ["/teacher/schedule"],
    entries: [{ place: "sidebar", label: "课表管理", order: 50 }] },
  { key: "groups", name: "班级管理", area: "teacher", tier: "core", roles: T,
    summary: "班级、分组和学生名单导入。",
    usedWhen: "打开班级管理。", routes: ["/teacher/groups"],
    entries: [{ place: "sidebar", label: "班级管理", order: 60 }] },
  { key: "ai_prep_tools", name: "AI 备课工具", area: "teacher", tier: "standard", roles: T,
    summary: "教案润色、思政挖掘、试题分析、试卷批阅四个 AI 工具。",
    usedWhen: "打开并生成过结果（AI 用途里能看到每个工具用了几次）。", routes: ["/teacher/ai-assistant"],
    ai: ["lessonPolish", "ideologyMining", "questionAnalysis", "examCheck"],
    entries: [{ place: "sidebar", label: "AI 备课工具", order: 70 }, { place: "topbar", label: "AI 备课工具", order: 10 }] },
  { key: "ai_workbench", name: "AI 用量与设置", area: "teacher", tier: "standard", roles: T,
    summary: "看 AI 用量，调整各个 AI 用途的模型设置。",
    usedWhen: "打开这个页面。", routes: ["/teacher/ai-workbench"],
    entries: [{ place: "sidebar", label: "AI 用量与设置", order: 80 }] },

  // ---------- 学生 ----------
  { key: "student_dashboard", name: "学生仪表盘", area: "student", tier: "core", roles: S,
    summary: "待完成任务、最近成绩和公告。",
    usedWhen: "打开仪表盘。", routes: ["/dashboard"],
    entries: [{ place: "sidebar", label: "仪表盘", order: 10 }] },
  { key: "student_tasks", name: "任务中心", area: "student", tier: "core", roles: S,
    summary: "学生所有课程的任务列表。",
    usedWhen: "打开任务中心。", routes: ["/tasks"],
    entries: [{ place: "sidebar", label: "任务中心", order: 20 }] },
  { key: "simulation", name: "模拟对话", area: "student", tier: "core", roles: S,
    summary: "和 AI 客户对话完成任务，交卷后 AI 评分。",
    usedWhen: "打开并交卷（交卷由服务端在保存成功后记录）。", routes: ["/sim/[id]"], actions: { submit: "交卷" }, serverActions: ["submit"], ai: ["simulation"] },
  { key: "quiz", name: "测验", area: "student", tier: "core", roles: S,
    summary: "选择、判断、简答题作答，客观题自动判分。",
    usedWhen: "打开并交卷（交卷由服务端在保存成功后记录）。", hostPages: ["/tasks/[id]"], actions: { submit: "交卷" }, serverActions: ["submit"] },
  { key: "subjective", name: "主观题", area: "student", tier: "core", roles: S,
    summary: "按评分标准写答案或上传附件，AI 按标准评分。",
    usedWhen: "打开并提交（提交由服务端在保存成功后记录）。", hostPages: ["/tasks/[id]"], actions: { submit: "提交" }, serverActions: ["submit"] },
  { key: "student_courses", name: "我的课程", area: "student", tier: "core", roles: S,
    summary: "学生的课程列表。",
    usedWhen: "打开我的课程。", routes: ["/courses"],
    entries: [{ place: "sidebar", label: "我的课程", order: 30 }] },
  { key: "student_course_content", name: "课程内容", area: "student", tier: "core", roles: S,
    summary: "一门课的章节和任务安排，「继续上次」。",
    usedWhen: "打开一门课程。", routes: ["/courses/[id]"],
    entries: [{ place: "student_course_tab", label: "内容", order: 10, tab: "content" }] },
  { key: "student_course_tasks", name: "课程里的任务", area: "student", tier: "standard", roles: S,
    summary: "课程页「任务」标签：这门课的全部任务。",
    usedWhen: "打开这个标签。", hostPages: ["/courses/[id]"],
    entries: [{ place: "student_course_tab", label: "任务", order: 20, tab: "tasks" }] },
  { key: "student_course_grades", name: "课程里的成绩", area: "student", tier: "standard", roles: S,
    summary: "课程页「成绩」标签：这门课的成绩。",
    usedWhen: "打开这个标签。", hostPages: ["/courses/[id]"],
    entries: [{ place: "student_course_tab", label: "成绩", order: 30, tab: "grades" }] },
  { key: "student_course_announcements", name: "课程公告", area: "student", tier: "standard", roles: S,
    summary: "课程页「公告」标签。",
    usedWhen: "打开这个标签。", hostPages: ["/courses/[id]"],
    entries: [{ place: "student_course_tab", label: "公告", order: 40, tab: "announcements" }] },
  { key: "student_grades", name: "我的成绩", area: "student", tier: "core", roles: S,
    summary: "已公布的成绩和评语。",
    usedWhen: "打开我的成绩。", routes: ["/grades"],
    entries: [{ place: "sidebar", label: "我的成绩", order: 40 }] },
  { key: "student_schedule", name: "课表", area: "student", tier: "standard", roles: S,
    summary: "学生的上课时间和任务截止日历。",
    usedWhen: "打开课表。", routes: ["/schedule"],
    entries: [{ place: "sidebar", label: "课表", order: 50 }] },
  { key: "study_buddy", name: "学习伙伴", area: "student", tier: "standard", roles: S,
    summary: "学生向 AI 学习伙伴提问，也能在模拟对话旁边打开。",
    usedWhen: "打开学习伙伴。", routes: ["/study-buddy"], hostPages: ["/sim/[id]"], ai: ["studyBuddyReply"],
    entries: [{ place: "topbar", label: "学习伙伴", order: 10 }] },
  { key: "student_card", name: "学生作答卡（消费优化卡）", area: "student", tier: "experiment", roles: ALL,
    summary: "模拟对话右侧可填写的卡片，老师批改时看到完整对话和卡片。",
    usedWhen: "见试做功能页「完整用一次」。", hostPages: ["/sim/[id]"], flag: "student_card" },
  { key: "teaching_mode", name: "新教学模式（模拟对话）", area: "student", tier: "experiment", roles: ALL,
    summary: "按任务打开：客户只答所问，按核定事实和账本回答；考核时关提示和学习伙伴。",
    usedWhen: "见试做功能页「完整用一次」。", hostPages: ["/sim/[id]"], flag: "teaching_mode" },

  // ---------- 所有人 ----------
  { key: "account_settings", name: "个人资料与安全", area: "shared", tier: "standard", roles: ALL,
    summary: "改名字、改密码。",
    usedWhen: "打开设置页。", routes: ["/settings"] },
  { key: "notifications", name: "站内通知", area: "shared", tier: "standard", roles: ALL,
    summary: "顶栏铃铛：催交、成绩公布、新任务。",
    usedWhen: "点开铃铛。", hostPages: ["/dashboard", "/teacher/dashboard"] },
  { key: "feedback", name: "反馈", area: "shared", tier: "standard", roles: ALL,
    summary: "报告问题或提建议，自动带截图和页面信息。",
    usedWhen: "打开反馈框。", hostPages: ["/dashboard", "/teacher/dashboard"] },

  // ---------- 管理员 ----------
  { key: "admin_audit", name: "审计中心", area: "admin", tier: "standard", roles: A,
    summary: "登录、改分、权限等操作记录。",
    usedWhen: "打开审计中心。", routes: ["/admin/audit"],
    entries: [{ place: "sidebar", label: "审计中心", order: 110 }] },
  { key: "admin_feedback", name: "反馈收件箱", area: "admin", tier: "standard", roles: A,
    summary: "所有人提交的反馈。",
    usedWhen: "打开反馈收件箱。", routes: ["/admin/feedback"],
    entries: [{ place: "sidebar", label: "反馈收件箱", order: 120 }] },
  { key: "admin_features", name: "试做功能", area: "admin", tier: "standard", roles: A,
    summary: "试做功能先开给谁、紧急停用。",
    usedWhen: "打开试做功能页。", routes: ["/admin/features"],
    entries: [{ place: "sidebar", label: "试做功能", order: 130 }] },
  { key: "admin_usage", name: "功能使用", area: "admin", tier: "standard", roles: A,
    summary: "每个功能有多少人用、谁用过、AI 费用和反馈。",
    usedWhen: "打开功能使用页。", routes: ["/admin/usage"],
    entries: [{ place: "sidebar", label: "功能使用", order: 140 }] },
] as const satisfies readonly CatalogFeature[];

export type CatalogKey = (typeof CATALOG)[number]["key"];

export const FEATURE_CATALOG: readonly CatalogFeature[] = CATALOG;

/** 不登录也能打开、不记使用的页面 */
export const PUBLIC_PAGES: readonly string[] = ["/", "/login", "/register"];

export const AREA_LABEL: Record<FeatureArea, string> = {
  teacher: "老师",
  student: "学生",
  shared: "所有人",
  admin: "管理员",
};
export const TIER_LABEL: Record<FeatureTier, string> = { core: "核心", standard: "普通", experiment: "试做" };

/** AI 用途（AiRun.feature）的中文名；新增 AI 用途时这里不补会编译失败 */
export const AI_USE_LABEL: Record<AIFeature, string> = {
  simulation: "模拟对话回复",
  evaluation: "模拟对话批改",
  studyBuddyReply: "学习伙伴回复",
  studyBuddySummary: "学习伙伴提问归纳",
  quizGrade: "测验简答批改",
  subjectiveGrade: "主观题批改",
  taskDraft: "课程素材出题",
  quizDraft: "AI 出测验题",
  subjectiveDraft: "AI 出主观题",
  importParse: "资料与题目导入",
  insights: "任务洞察与教学建议",
  weeklyInsight: "本周洞察",
  lessonPolish: "教案完善",
  ideologyMining: "思政挖掘",
  questionAnalysis: "搜题与解析",
  examCheck: "试卷检查",
};

export function getCatalogFeature(key: string): CatalogFeature | undefined {
  return FEATURE_CATALOG.find((f) => f.key === key);
}

/** 页面打开或按钮能记的动作：「打开」加上登记过的动作 */
export function isCatalogAction(key: string, action: string): boolean {
  const def = getCatalogFeature(key);
  if (!def) return false;
  return action === "open" || Object.prototype.hasOwnProperty.call(def.actions ?? {}, action);
}

/** 浏览器能上报的动作：「打开」和登记过、又不是只由服务端记录的动作 */
export function isClientAction(key: string, action: string): boolean {
  if (!isCatalogAction(key, action)) return false;
  return !(getCatalogFeature(key)?.serverActions ?? []).includes(action);
}

function splitPath(path: string): string[] {
  const clean = path.split(/[?#]/)[0].replace(/\/+$/, "");
  return clean.split("/").filter(Boolean);
}

export function matchRoute(pattern: string, path: string): boolean {
  const p = splitPath(pattern);
  const s = splitPath(path);
  if (p.length !== s.length) return false;
  return p.every((part, i) => (/^\[[^\]]+\]$/.test(part) ? s[i].length > 0 : part === s[i]));
}

/** 地址 + 角色 → 功能。按目录顺序取第一个角色和地址都匹配的；没有则 undefined。 */
export function resolveFeatureByPath(path: string, role: string | null | undefined): CatalogFeature | undefined {
  if (!role) return undefined;
  return FEATURE_CATALOG.find(
    (f) => (f.roles as readonly string[]).includes(role) && (f.routes ?? []).some((r) => matchRoute(r, path)),
  );
}
