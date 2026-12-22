import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { aiRun: { findMany: vi.fn() }, asyncJob: { findMany: vi.fn() }, usageEvent: { findMany: vi.fn() }, submission: { count: vi.fn() } },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/services/usage-report.service", async (original) => ({ ...(await original<object>()), getUsageReport: vi.fn() }));

import { adviseOn, getFeatureReview, getFeatureTrouble } from "@/lib/services/feature-trouble.service";
import { getUsageReport, type FeatureUsageRow } from "@/lib/services/usage-report.service";

/** 出过事的功能：坏了修一下就好，还是设计有问题，给出依据；定的人是负责人。 */
const NOW = new Date("2026-12-22T06:00:00Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const usage = (key: string, student: number, teacher: number, returning: number) =>
  ({ key, people: { student, teacher, admin: 0, total: student + teacher }, returning }) as unknown as FeatureUsageRow;

let failed: Array<{ feature: string; userId: string | null; metadata: unknown; createdAt: Date }>;
let blocked: Array<{ feature: string; metadata: unknown }>;
let runs: object[];

beforeEach(() => {
  vi.clearAllMocks();
  failed = []; blocked = []; runs = [];
  prismaMock.usageEvent.findMany.mockImplementation(async (args: { where: { action: string } }) => (args.where.action === "blocked" ? blocked : failed));
  prismaMock.aiRun.findMany.mockImplementation(async (args: { where: { status: unknown } }) => (args.where.status === "failed" ? [] : runs));
  prismaMock.asyncJob.findMany.mockResolvedValue([]);
});

/** 一次事：1 小时内连着 3 次 */
const burst = (feature: string, hours: number, code = "TypeError") =>
  [0, 0.1, 0.2].map((h) => ({ feature, userId: `u${h}`, createdAt: ago(hours - h), metadata: { code, route: `page:${feature}` } }));
const trouble = (features: FeatureUsageRow[], days = 14) => getFeatureTrouble({ features, days, now: NOW });

describe("建议和依据", () => {
  it("出过一次事、有人在用：留着，修好就行", async () => {
    failed = burst("groups", 30);
    expect(await trouble([usage("groups", 0, 3, 2)])).toMatchObject([{
      key: "groups", name: "班级管理", incidents: 1, ownIncidents: 1, failures: 3, advice: "fix",
      because: ["近 14 天因为我们自己的原因出过 1 次事", "学生 0 人、老师 3 人用过，2 人不止用了一天"],
      reasons: [{ reason: "code", signature: "TypeError", count: 3 }],
    }]);
  });

  it("一直坏着，所以没人用成：先修，不建议去掉；后台自己跑坏、没人试过的才考虑去掉", async () => {
    failed = burst("announcements", 30);
    expect(await trouble([])).toMatchObject([{ advice: "fix", because: [expect.any(String), "没有学生和老师用成过，但有人试过"] }]);
    failed = failed.map((row) => ({ ...row, userId: null, metadata: { code: "TypeError", route: "/api/lms/announcements" } }));
    expect(await trouble([])).toMatchObject([{ advice: "fix" }]); // 接口没写是谁调的，也是有人在用
    failed = failed.map((row) => ({ ...row, metadata: { code: "TypeError", route: "/api/cron/announcements" } }));
    expect(await trouble([])).toMatchObject([{ advice: "drop" }]);
  });

  it("隔几天又坏，出过 3 次事：建议改设计", async () => {
    failed = [...burst("groups", 300), ...burst("groups", 200), ...burst("groups", 100)];
    expect(await trouble([usage("groups", 0, 3, 2)])).toMatchObject([{ incidents: 3, advice: "redesign" }]);
  });

  it("没坏，但同一个提示挡住人 10 次：也建议改设计；挡几次不列", async () => {
    blocked = Array.from({ length: 9 }, () => ({ feature: "publish_task", metadata: { code: "TASK_CONFIG_INCOMPLETE" } }));
    expect(await trouble([])).toEqual([]);
    blocked.push(blocked[0]);
    expect(await trouble([usage("publish_task", 0, 5, 3)])).toMatchObject([{ advice: "redesign", failures: 0, blocked: [{ code: "TASK_CONFIG_INCOMPLETE", count: 10 }], because: ["同一个提示挡住人 10 次", expect.any(String)] }]);
  });

  it("两周没人用成，是因为一直被同一个提示挡住：建议改设计，不当成没人用", async () => {
    blocked = Array.from({ length: 10 }, () => ({ feature: "announcements", metadata: { code: "NOT_REMINDABLE" } }));
    expect(await trouble([])).toMatchObject([{ advice: "redesign", because: ["同一个提示挡住人 10 次", "没有学生和老师用成过，但有人试过"] }]);
  });

  it("和开单用同一个尺子：一天 5 次才算出事，隔半天坏一次、攒满 5 次不算", async () => {
    const every = (hours: number) => [0, 1, 2, 3, 4].map((i) => ({ feature: "groups", userId: "t1", createdAt: ago(200 - i * hours), metadata: { code: "TypeError", route: "/api/lms/groups" } }));
    failed = every(12);
    expect(await trouble([])).toEqual([]);
    failed = every(5);
    expect(await trouble([])).toMatchObject([{ incidents: 1 }]);
  });

  it("都是 AI 服务或账号的问题：不怪功能，也不算进我们自己出的事", async () => {
    runs = [30, 20, 10].map((minutes) => ({ feature: "simulation", status: "failed", createdAt: ago(minutes / 60), userId: `s${minutes}`, model: "m", error: "Insufficient Balance (HTTP 402)", metadata: {} }));
    expect(await trouble([usage("simulation", 20, 0, 9)])).toMatchObject([{ key: "simulation", ownIncidents: 0, advice: "not_ours" }]);
  });

  it("只失败一两次的不列；只看失败和被挡住的记录，不取作答", async () => {
    failed = burst("groups", 30).slice(0, 2);
    expect(await trouble([])).toEqual([]);
    failed = burst("grading", 30).slice(0, 2); // 接口偶尔错，不等于作业自动重批 3 次都没成
    expect(await trouble([])).toEqual([]);
    for (const [args] of prismaMock.usageEvent.findMany.mock.calls) expect(Object.keys(args.select).sort().join()).toMatch(/^(createdAt,feature,metadata,role,userId|feature,metadata)$/);
  });

  it("时间再长也只看最近 30 天，免得拖慢服务器", async () => {
    await trouble([], 180);
    expect(prismaMock.aiRun.findMany.mock.calls[0][0].where.createdAt).toEqual({ gte: ago(30 * 24) });
  });
});

describe("要不要去掉", () => {
  const row = (over: Partial<Parameters<typeof adviseOn>[0]>) => ({ tier: "standard" as const, ownIncidents: 1, blocked: [], used: { student: 0, teacher: 0, returning: 0 }, tried: false, ...over });

  it("普通功能，出过事，两周里没有一个学生或老师用过：考虑去掉", () => {
    expect(adviseOn(row({}), 14).advice).toBe("drop");
  });

  it.each([
    ["核心功能", { tier: "core" as const }, 14],
    ["试做功能（有自己的评审）", { tier: "experiment" as const }, 14],
    ["登录、交卷这些不在目录里的", { tier: null }, 14],
    ["有人在用，哪怕只有一个：先修", { used: { student: 0, teacher: 1, returning: 0 } }, 14],
    ["没人用成，但有人试过：可能一直坏着", { tried: true }, 14],
    ["只看了一周，还说不准", {}, 7],
  ])("不建议去掉：%s", (_name, over, days) => {
    expect(adviseOn(row(over), days).advice).toBe("fix");
  });
});

it("和使用数据放在同一份汇总里", async () => {
  failed = burst("groups", 30);
  vi.mocked(getUsageReport).mockResolvedValue({ days: 14, until: NOW.toISOString(), features: [usage("groups", 0, 3, 2)] } as never);
  expect(await getFeatureReview({ days: 14 })).toMatchObject({ days: 14, trouble: [{ key: "groups", advice: "fix" }] });
});
