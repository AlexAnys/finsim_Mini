import { beforeEach, describe, expect, it, vi } from "vitest";

// 老师「撤销批改」后重新出分，学生一直停在「等待公布」：撤销批改顺手写了「老师撤回过公布」的标记（releaseSuppressedAt），
// 有标记的不自动公布、一键公布跳过、首页待公布不显示。这里用一张内存里的提交表走完整条链：
// 撤销批改 → 重新出分（AI 或老师）→ 自动 / 手动公布，核对学生什么时候看得到、通知发几次。
type Row = Record<string, unknown> & { id: string };
const table = new Map<string, Row>();
let instance: { releaseMode: "auto" | "manual"; autoReleaseAt: Date | null } = { releaseMode: "auto", autoReleaseAt: null };

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "taskInstance") {
      const want = cond as { releaseMode?: string; OR?: Array<{ autoReleaseAt: null | { lte: Date } }> };
      if (want.releaseMode && instance.releaseMode !== want.releaseMode) return false;
      if (!want.OR) return true;
      return want.OR.some((o) => (o.autoReleaseAt === null ? instance.autoReleaseAt === null : !!instance.autoReleaseAt && instance.autoReleaseAt <= o.autoReleaseAt.lte));
    }
    const value = row[key] ?? null;
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(value);
      if ("not" in c) return value !== c.not;
    }
    return value === cond;
  });
}
function apply(row: Row, data: Record<string, unknown>) {
  for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
  return { ...row };
}

vi.mock("@/lib/db/prisma", () => {
  const submission = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (table.has(where.id) ? { ...table.get(where.id)! } : null)),
    findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => [...table.values()].filter((r) => matches(r, where)).map((r) => ({ ...r }))),
    update: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const row = [...table.values()].find((r) => matches(r, where));
      if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
      return apply(row, data);
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const rows = [...table.values()].filter((r) => matches(r, where));
      rows.forEach((r) => apply(r, data));
      return { count: rows.length };
    }),
    updateManyAndReturn: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) =>
      [...table.values()].filter((r) => matches(r, where)).map((r) => ({ id: apply(r, data).id }))),
  };
  const prisma = {
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
    submission,
    asyncJob: { updateMany: vi.fn(async () => ({ count: 0 })) },
    subjectiveSubmission: { update: vi.fn(async () => ({})) },
    taskInstance: { findUnique: vi.fn(async () => instance) },
  };
  return { prisma };
});
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceWritable: vi.fn(async () => {}), assertSubmissionReadable: vi.fn(async () => {}) }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/services/notification.service", () => ({ notifyGradesReleased: vi.fn(async () => 1) }));

import { notifyGradesReleased } from "@/lib/services/notification.service";
import { autoReleaseSubmissions, batchReleaseSubmissions, releaseSubmission, unreleaseSubmission } from "@/lib/services/release.service";
import { ungradeSubmission, updateSubmissionGrade } from "@/lib/services/submission.service";

const teacher = { id: "t1", role: "teacher" };
const notified = () => (notifyGradesReleased as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
const get = (id = "s1") => table.get(id)!;
function seed(over: Partial<Row> = {}) {
  const row: Row = {
    id: "s1", taskId: "t", taskInstanceId: "i", taskType: "subjective", studentId: "stu", status: "graded", score: 80, maxScore: 100,
    gradedAt: new Date("2026-12-01T08:00:00Z"), releasedAt: new Date("2026-12-01T08:00:00Z"), releaseSuppressedAt: null, reviewReason: null, deletedAt: null, ...over,
  };
  table.set(row.id, row);
  return row;
}
/** AI 重新批完：和 grading.service 一样，带上「按任务设置该不该当场公布」的时间 */
const aiRegrade = (id = "s1", extra: Record<string, unknown> = {}) => updateSubmissionGrade(id, { status: "graded", score: 90, maxScore: 100, releasedAt: new Date(), ...extra });
/** 老师自己打分：和 /api/submissions/[id]/grade 一样，不带公布时间 */
const teacherRegrade = (id = "s1") => updateSubmissionGrade(id, { status: "graded", score: 88, maxScore: 100, clearReview: true });

beforeEach(() => {
  table.clear();
  instance = { releaseMode: "auto", autoReleaseAt: null };
  (notifyGradesReleased as ReturnType<typeof vi.fn>).mockClear();
});

describe("撤销批改后重新出分，按任务的公布方式发给学生", () => {
  it("撤销批改不加「撤回过公布」的标记，分数和公布状态清掉", async () => {
    seed();
    await ungradeSubmission("s1", "t1");
    expect(get()).toMatchObject({ status: "submitted", score: null, releasedAt: null, releaseSuppressedAt: null });
  });

  it("自动公布的任务：AI 重新批完当场公布，学生收到一次通知", async () => {
    seed();
    await ungradeSubmission("s1", "t1");
    await aiRegrade();
    expect(get().releasedAt).toBeInstanceOf(Date);
    expect(notified()).toEqual([["s1"]]);
  });

  it("自动公布的任务：老师自己打分后，定时自动公布把它发出去，通知一次；再扫一遍不重复发", async () => {
    seed();
    await ungradeSubmission("s1", "t1");
    await teacherRegrade();
    expect(get().releasedAt).toBeNull();
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 1 });
    expect(get().releasedAt).toBeInstanceOf(Date);
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
    expect(notified()).toEqual([["s1"]]);
  });

  it("自动公布时间没到：重新出分后先不公布，到点才公布", async () => {
    const at = new Date(Date.now() + 3600_000);
    instance = { releaseMode: "auto", autoReleaseAt: at };
    seed();
    await ungradeSubmission("s1", "t1");
    await aiRegrade();
    expect(get().releasedAt).toBeNull();
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
    expect(notified()).toEqual([]);
    expect(await autoReleaseSubmissions(new Date(at.getTime() + 1000))).toMatchObject({ released: 1 });
    expect(notified()).toEqual([["s1"]]);
  });

  it("手动公布的任务：重新出分后不自动公布，老师一键公布能带上它", async () => {
    instance = { releaseMode: "manual", autoReleaseAt: null };
    seed();
    await ungradeSubmission("s1", "t1");
    await aiRegrade();
    expect(get().releasedAt).toBeNull();
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
    expect(await batchReleaseSubmissions(["s1"], teacher, true)).toEqual({ released: 1, skipped: 0, releasedIds: ["s1"] });
    expect(get().releasedAt).toBeInstanceOf(Date);
    expect(notified()).toEqual([["s1"]]);
  });

  it("重新批出来要老师复核的，仍不公布", async () => {
    seed();
    await ungradeSubmission("s1", "t1");
    await aiRegrade("s1", { releasedAt: undefined, reviewReason: "引用核对不上" });
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
    expect(await batchReleaseSubmissions(["s1"], teacher, true)).toMatchObject({ released: 0 });
    expect(get().releasedAt).toBeNull();
    expect(notified()).toEqual([]);
  });
});

describe("老师自己撤回过公布的，继续扣住", () => {
  for (const mode of ["auto", "manual"] as const) {
    it(`先撤回公布、再撤销批改、再重新出分（${mode === "auto" ? "自动" : "手动"}公布的任务）：不自动公布、一键公布也不带，单独公布才发`, async () => {
      instance = { releaseMode: mode, autoReleaseAt: null };
      seed();
      await unreleaseSubmission("s1", teacher);
      const mark = get().releaseSuppressedAt;
      expect(mark).toBeInstanceOf(Date);
      await ungradeSubmission("s1", "t1");
      // 撤销批改不清掉、也不改写老师撤回时留下的标记
      expect(get().releaseSuppressedAt).toBe(mark);
      await aiRegrade();
      await teacherRegrade();
      expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
      expect(await batchReleaseSubmissions(["s1"], teacher, true)).toEqual({ released: 0, skipped: 1, releasedIds: [] });
      expect(get().releasedAt).toBeNull();
      expect(notified()).toEqual([]);
      await releaseSubmission("s1", teacher);
      expect(get()).toMatchObject({ releaseSuppressedAt: null });
      expect(get().releasedAt).toBeInstanceOf(Date);
      expect(notified()).toEqual([["s1"]]);
    });
  }

  it("撤销批改和另一位老师的撤回公布撞在一起，不管谁先谁后，标记都在", async () => {
    seed();
    await ungradeSubmission("s1", "t1");
    await unreleaseSubmission("s1", teacher);
    expect(get().releaseSuppressedAt).toBeInstanceOf(Date);

    seed({ id: "s2" });
    await unreleaseSubmission("s2", teacher);
    await ungradeSubmission("s2", "t1");
    expect(get("s2").releaseSuppressedAt).toBeInstanceOf(Date);
    await aiRegrade("s2");
    expect(get("s2").releasedAt).toBeNull();
  });
});

describe("以前已经卡住的（库里已有标记、已出分、没公布）", () => {
  it("上线后不会被自动公布或一键公布带出去，老师逐份点公布才发", async () => {
    seed({ releasedAt: null, releaseSuppressedAt: new Date("2026-12-10T00:00:00Z") });
    expect(await autoReleaseSubmissions(new Date())).toMatchObject({ released: 0 });
    expect(await batchReleaseSubmissions(["s1"], teacher, true)).toMatchObject({ released: 0, skipped: 1 });
    await teacherRegrade();
    expect(get().releasedAt).toBeNull();
    expect(notified()).toEqual([]);
    await releaseSubmission("s1", teacher);
    expect(get().releasedAt).toBeInstanceOf(Date);
    expect(notified()).toEqual([["s1"]]);
  });
});
