/**
 * 试做功能的唯一登记处。
 *
 * 新增一个试做功能只需三步：
 * 1. 在 DEFINITIONS 里加一项（key 一旦上线不再改名）。
 * 2. 在老师能看到的入口处调用 isFeatureEnabled(key, userId)，没打开就不显示。
 * 3. 在关键步骤调用 recordUsage({ feature: key, action, ... })，action 必须写在 actions 里。
 *
 * 开放给谁、紧急停用，都在管理员的「试做功能」页里改，不需要重新部署。
 * 说明见 agent_docs/feature-flags.md。
 */

export type UsageRole = "student" | "teacher" | "admin";

export interface FeatureDefinition {
  /** 稳定 id，小写加下划线；数据库 FeatureFlag.key、UsageEvent.feature 都用它 */
  key: string;
  /** 给管理员看的中文名 */
  name: string;
  /** 一句话说明它做什么 */
  description: string;
  /** 这个功能的「完整用一次」指什么，用来判断提出者是否用满 3 次 */
  completeUse: string;
  /** 允许记录的使用动作 */
  actions: readonly string[];
  /**
   * 其中允许浏览器直接上报的动作，及允许上报的角色（其余动作只能由服务端记录，防止伪造）。
   * 老师和管理员上报时还要求这个功能对他打开；学生上报时要求功能没有紧急停用。
   */
  clientActions: Readonly<Record<string, readonly UsageRole[]>>;
  /** 管理员页上每个动作的中文名 */
  actionLabels: Readonly<Record<string, string>>;
  /**
   * 管理员还没动过开关（表里没有这一行）时的开放范围；不写为 off，只给名单里的人。
   * 写 all 表示默认所有人打开，管理员仍可在「试做功能」页关闭或紧急停用。
   */
  defaultRollout?: "off" | "all";
}

const DEFINITIONS = [
  {
    key: "student_card",
    name: "学生作答卡（消费优化卡）",
    // 2026-12-07 Yangsen 定：提出的老师试用认可后，默认对所有老师打开，管理员可关闭
    defaultRollout: "all",
    description:
      "模拟对话右侧可填写的卡片：学生边聊边填、引用客户原话、发给客户确认；老师批改时看到完整对话和卡片。",
    completeUse:
      "老师发布一个带卡片的任务，至少一名学生交了卡片，老师在批改里打开看过；按班级计。",
    actions: [
      "task_enabled",
      "preview",
      "publish",
      "quote",
      "send_to_client",
      "submit",
      "teacher_view",
      "score_adjust",
    ],
    clientActions: {
      quote: ["student", "teacher", "admin"],
      teacher_view: ["teacher", "admin"],
    },
    actionLabels: {
      task_enabled: "出题时选用",
      preview: "老师预览",
      publish: "发布",
      quote: "引用原话",
      send_to_client: "发给客户",
      submit: "学生提交",
      teacher_view: "老师查看",
      score_adjust: "老师改分",
    },
  },
  {
    key: "teaching_mode",
    name: "新教学模式（模拟对话）",
    // 2026-12-16 Yangsen 定：T3 的新提示词和评分按任务可选，先在一个任务试点；默认只给名单里的老师
    description:
      "模拟对话任务可选：客户只答所问、不反问学生，按老师写的核定事实和月均账本回答；可设为考核（关提示和学习伙伴）或改由 AI 访谈学生。评分逐项找学生原话作证据、可按老师写的分值逐点给分，拿不准的先不出分交老师复核。",
    completeUse:
      "老师发布一个打开新教学模式的任务，至少一名学生完成对话并提交；按任务计。",
    actions: ["task_enabled", "chat"],
    clientActions: {},
    actionLabels: {
      task_enabled: "出题时打开",
      chat: "学生对话",
    },
  },
] as const satisfies readonly FeatureDefinition[];

export type FeatureKey = (typeof DEFINITIONS)[number]["key"];

export const FEATURES: readonly FeatureDefinition[] = DEFINITIONS;

export function getFeatureDefinition(key: string): FeatureDefinition | undefined {
  return FEATURES.find((f) => f.key === key);
}

export function isKnownFeature(key: string): key is FeatureKey {
  return getFeatureDefinition(key) !== undefined;
}

/** 服务端可记录：动作登记在 actions 里即可。 */
export function isServerAction(key: string, action: string): boolean {
  const def = getFeatureDefinition(key);
  return !!def && def.actions.includes(action);
}

/** 浏览器可上报：动作登记在 clientActions 里，且上报者的角色在允许范围内。 */
export function isClientAction(key: string, action: string, role: string | null | undefined): boolean {
  const def = getFeatureDefinition(key);
  if (!def || !role) return false;
  const roles = def.clientActions[action] as readonly string[] | undefined;
  return !!roles && roles.includes(role);
}
