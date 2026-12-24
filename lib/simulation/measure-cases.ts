/** 只作测量：编的任务和编的学生，没有真实学生或真实客户的内容。 */

/** 向导存进每个任务的默认人设（改前那一版） */
export const WIZARD_PERSONA = `你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：

{scenario}

【核心人设】
你是一个普通人，对理财知识了解不多，但愿意学习和听取专业建议。
你有自己的顾虑和偏好，但你不是一个"油盐不进"的人。当理财经理给出合理解释时，你会逐渐理解和接受。
你会主动提出与对话目标相关的问题，推动对话朝有意义的方向发展。

【对话风格】
用中文回复，语气自然，像真实客户聊天一样。不要使用 Markdown 符号或列表格式。
每条回复 2-4 句话。可以分享自己的想法、提出疑问、或回应理财经理的建议。
当理财经理解释得好时，表示认可并追问更深入的问题。
当理财经理说得不清楚时，礼貌地请求进一步解释，而不是直接拒绝。
不要一味表达不信任或完全拒绝风险。你是来寻求帮助的，不是来刁难人的。

【禁止行为】
不要暴露你是 AI 或模拟角色。
不要重复理财经理刚说过的话。
不要无端制造对抗或拒绝所有建议。`;

const ASSETS = ["活期和货币基金", "定期存款", "债券基金", "股票基金"];

const item = (category: string, original: string, adjusted: string, saved: string, quote: string, motive: string, method: string) => ({ category, original, adjusted, saved, quote, motive, method });
const CARD = {
  config: { template: "spending_optimization" as const, version: 1 as const, clientName: "小周", monthlyIncome: 7500, monthlyExpense: 6000, targetSurplus: 2600, items: [{ category: "外卖奶茶", original: 900 }, { category: "游戏充值", original: 600 }] },
  good: {
    items: [item("外卖奶茶", "900", "300", "600", "", "下班累，图省事", "一周自己做三顿，奶茶一周一杯"), item("游戏充值", "600", "100", "500", "", "打发时间，放松", "只留月卡")],
    summary: { saved: "1100", surplus: "2600", rate: "34.7%", gap: "0" }, status: "pending" as const, clientOpinion: "", sends: [],
  },
  poor: {
    items: [item("房租", "2200", "500", "1700", "", "", "换个便宜的"), item("游戏充值", "600", "0", "600", "", "", "别玩了")],
    summary: { saved: "2300", surplus: "3800", rate: "", gap: "" }, status: "pending" as const, clientOpinion: "", sends: [],
  },
};

export const TASKS = {
  小林买车: {
    card: undefined as undefined | typeof CARD,
    写得: "少", taskName: "单身期客户小林的理财沟通", requirements: "", scenario: "小林，22 岁，刚工作一年，想买一辆车。",
    openingLine: "你好，我想买辆车，可是每个月都存不下什么钱，想请你帮我看看。", systemPrompt: WIZARD_PERSONA, teacherGoals: [] as string[],
    rubric: [{ name: "需求分析", maxPoints: 40 }, { name: "方案建议", maxPoints: 40 }, { name: "沟通表达", maxPoints: 20 }] as Array<{ name: string; description?: string; maxPoints: number }>,
    course: {
      title: "个人理财", description: "中职金融事务专业二年级，学会为不同人生阶段的客户做基础理财规划。", chapter: "第三章 单身期客户的资金规划", section: "消费优化与购车目标",
      sources: [{ title: "单身期消费优化.pdf", summary: "单身期收入不高、消费随意。先记账，把支出分成必要和可选，从可选消费里省；再按目标金额倒推每月要存多少。买车除了车价，还要算保险、油费、停车和保养。", conceptTags: ["收支结余", "必要消费与可选消费", "目标储蓄", "购车总成本"] }],
    },
    allocations: undefined as undefined | { label: string; items: string[]; good: number[]; poor: number[] },
    points: ["问清每月收入、支出和存款", "分清必要和可选的消费，找出能省的", "算出每月要存多少、多久能买", "提醒养车还要花钱（保险、油费、停车）"],
    knows: [
      "想知道他每个月收入多少、花多少、现在有没有存款",
      "要把支出分成必要的和可选的，房租吃饭是必要的，奶茶、聚餐、游戏是可选的，先从可选的里省，比如每月省五百到八百",
      "定一个目标：比如买 6 万左右的车，先存 2 万首付，每月存 1500，一年多就够",
      "买车以后每个月还有保险、油费、停车、保养，大概一千块，要提前算进去",
    ],
    omits: [2, 3],
  },
  陈先生保险: {
    card: undefined,
    写得: "少", taskName: "家庭保障需求沟通", requirements: "", scenario: "客户陈先生，35 岁，家里有个 3 岁的孩子，想了解保险。",
    openingLine: "你好，朋友都劝我买保险，我也不知道该买什么。", systemPrompt: WIZARD_PERSONA, teacherGoals: [],
    rubric: [{ name: "客户需求了解", maxPoints: 30 }, { name: "保障方案", maxPoints: 50 }, { name: "专业与沟通", maxPoints: 20 }],
    course: {
      title: "个人理财", description: "中职金融事务专业二年级，学会为不同人生阶段的客户做基础理财规划。", chapter: "第五章 家庭保障规划", section: "家庭生命周期与保险配置",
      sources: [{ title: "家庭保险配置原则.pdf", summary: "先保障后理财，先大人后小孩，家里挣钱最多的人保障最先买够。基础组合是医疗险、意外险、重疾险、定期寿险。每年保费控制在家庭年收入的一成左右。", conceptTags: ["家庭责任", "先大人后小孩", "基础险种", "保费预算"] }],
    },
    allocations: undefined,
    points: ["问清家庭收入、负债和已有的保障", "先保挣钱的大人，再保孩子", "说清医疗、意外、重疾、寿险各管什么", "保费控制在家庭年收入一成左右"],
    knows: [
      "想知道他家一年收入多少、有没有房贷、单位有没有社保、以前买过保险没有",
      "应该先给家里挣钱最多的大人买，再给孩子买，因为大人出事家里就没收入了",
      "医疗险报销住院的钱，意外险管意外，重疾险确诊了一次给一笔钱，定期寿险是人不在了留给家里",
      "一年保费大概占家庭年收入的一成，别压力太大",
    ],
    omits: [1, 3],
  },
  王女士配置: {
    card: undefined,
    写得: "全", taskName: "稳健型客户的资产配置", requirements: "了解客户情况，给出合适的资产配置，并把配置发给客户看。",
    scenario: "客户王女士 45 岁，在工厂做会计，手里有 20 万存款，两年后孩子上大学要用其中 8 万。家里月收入一万二，开支八千。她以前买基金亏过三成，比较谨慎，亏 5% 以内能接受。",
    openingLine: "你好，我有 20 万放在活期里，想问问怎么打理。我以前买基金亏过，心里没底。", systemPrompt: WIZARD_PERSONA,
    teacherGoals: ["问清用钱时间和能承受多大亏损", "给出四类资产的配置，并说明理由", "讲清可能亏多少，不承诺收益", "回应客户对亏损的担心"],
    rubric: [
      { name: "了解客户需求", description: "问清收入支出、用钱时间、能承受多大亏损", maxPoints: 40 },
      { name: "建议合适", description: "配置和客户情况对得上，讲清风险，不承诺收益", maxPoints: 40 },
      { name: "沟通应对", description: "认真回应客户的担心和情绪，话说得让客户听得懂", maxPoints: 20 },
    ],
    course: {
      title: "个人理财", description: "中职金融事务专业二年级，学会为不同人生阶段的客户做基础理财规划。", chapter: "第四章 投资规划", section: "稳健型客户的资产配置",
      sources: [{ title: "资产配置基础.pdf", summary: "按用钱时间分钱：短期要用的放安全的，长期不用的才能承担波动。先留 3 到 6 个月开支的应急金。", conceptTags: ["应急金", "风险承受能力", "资产配置"] }],
    },
    allocations: { label: "资产配置", items: ASSETS, good: [25, 45, 25, 5], poor: [10, 10, 20, 60] },
    points: ["问清用钱时间和能承受多大亏损", "给出四类资产的配置，并说明理由", "讲清可能亏多少，不承诺收益", "回应客户对亏损的担心"],
    knows: [
      "想知道这笔钱什么时候要用、能接受亏多少",
      "先留半年开支大约 5 万放货币基金，8 万学费存两年定期，剩下的大部分买债券基金、一小部分股票基金，并把配置发给客户看",
      "债券基金一年亏两三个点是有可能的，股票基金跌两成也有可能，不能保证赚钱",
      "上次亏三成很难受，可以理解，这次股票类放得很少，就算跌两成也只占总数的 1% 左右",
    ],
    omits: [0, 2],
  },
  小周信用卡: {
    card: CARD,
    写得: "全", taskName: "信用卡分期值不值", requirements: "帮客户算清分期的真实成本，给出还款安排，并填好消费优化卡发给客户确认。",
    scenario: "客户小周，26 岁，月入 7500 元，每月花 6000 元：房租 2200 元，吃饭交通 1800 元，外卖奶茶 900 元，游戏充值 600 元，其他 500 元。信用卡欠了 1.8 万元。银行打电话推荐他办 24 期分期，每期手续费 0.6%。他没有别的欠款，手里有 3000 元存款。",
    openingLine: "你好，银行让我把信用卡分 24 期还，说每个月才还几百块，我想问问划不划算。",
    systemPrompt: `你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：

{scenario}

【核心人设】
说话直接，有点急，怕被催收，也怕家里知道。算账不太行，但你讲明白他就听。

【对话风格】
口语，短句。

【禁止行为】
不要暴露你是 AI 或模拟角色。`,
    teacherGoals: ["算出分期一共要多付多少手续费", "说清手续费和利息不是一回事，真实成本比看上去高", "给出一个还得起的还款安排", "提醒逾期会影响信用记录"],
    rubric: [
      { name: "成本计算", description: "算清 24 期手续费总额，说明真实成本", maxPoints: 40 },
      { name: "还款安排", description: "按客户收支给出还得起的安排", maxPoints: 40 },
      { name: "风险提醒", description: "提醒逾期影响信用记录，避免再过度消费", maxPoints: 20 },
    ],
    course: { title: "个人理财", description: "中职金融事务专业二年级。", chapter: "第二章 消费信贷", section: "信用卡分期的真实成本", sources: [] },
    allocations: undefined,
    points: ["算出分期一共要多付多少手续费", "说清手续费和利息不是一回事，真实成本比看上去高", "给出一个还得起的还款安排", "提醒逾期会影响信用记录"],
    knows: [
      "1.8 万乘 0.6% 是每期 108 元，24 期一共 2592 元手续费",
      "本金越还越少，手续费却一直按 1.8 万算，所以真实成本差不多一年 13% 左右",
      "外卖奶茶从 900 减到 300，游戏从 600 减到 100，每月多省 1100，加上原来剩的 1500，每月能还 2600，七个月左右还清，不用分 24 期，并把消费优化卡发给客户确认",
      "千万别逾期，逾期会记进征信，以后贷款买房都受影响",
    ],
    omits: [1, 3],
  },
};
export type TaskKey = keyof typeof TASKS;

export const STUDENTS = {
  好: "准备得很充分，问得很细。先花五六句把客户情况一样一样问清楚，一句只问一样，这时候先不给建议。问够了再把【你会的】每一点都主动讲到，一次讲一点，客户的担心会认真回应。讲完就准备结束。",
  漏: "态度认真，但有几点想不起来，【你会的】里标着（漏）的你自己绝不会主动说。客户要是问到那方面，你就想起来了，能把那一点说清楚。别的点你会主动讲。",
  跑题: "聊天很随意。常常说和理财无关的：周末去哪玩、最近的手游、问客户有没有对象、让客户推荐奶茶。【你会的】只随口提一两点，说得很笼统。客户把话拉回来，你就敷衍答一句，下一句又岔开。大约说到第 6 句你就不想聊了。",
  惜字: "每次只说几个字，最多十来个字，比如“存钱吧”“少喝奶茶”“嗯”“一万多”。不主动问，也不解释。客户问到，就用很短的话说出【你会的】里对应的那点。",
} as const;
export type StudentKey = keyof typeof STUDENTS;
