import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  $queryRaw: vi.fn(), $transaction: vi.fn(),
  submission: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), updateManyAndReturn: vi.fn() },
} }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceWritable: vi.fn(async () => {}), assertSubmissionReadable: vi.fn(async () => {}) }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/services/notification.service", () => ({ notifyGradesReleased: vi.fn(async () => 1) }));
import { prisma } from "@/lib/db/prisma";
import { notifyGradesReleased } from "@/lib/services/notification.service";
import { checkTranscript, signReply, usedOpeningLines, type ReceiptTurn } from "@/lib/simulation/transcript-receipt";
import { normalizeReplyText } from "@/lib/simulation/reply-text";
import { studentTaskView } from "@/lib/utils/student-task-view";
import { autoReleaseSubmissions, batchReleaseSubmissions, releaseSubmission } from "@/lib/services/release.service";
import { stripSubmissionForStudent, updateSubmissionGrade } from "@/lib/services/submission.service";

// 伪造客户对话（T3 对照第 2 项最小版）：服务器给每条客户回复签凭证，交卷时核对，对不上的转老师复核。
const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const SECRET = "test-secret-for-simulation-receipts-0123456789";
const binding = { taskInstanceId: "inst-1", studentId: "stu-1" };
const OPENING = "你好，我想了解一下理财。";
const teacher = { id: "t1", role: "teacher" } as never;

/** 按真实对话的顺序：学生发一句，服务器对「之前整段对话」签这条客户回复。 */
function converse(pairs: Array<[string, string]>, opening = OPENING): ReceiptTurn[] {
  const transcript: ReceiptTurn[] = [{ role: "ai", text: opening }];
  for (const [student, reply] of pairs) {
    transcript.push({ role: "student", text: student });
    transcript.push({ role: "ai", text: reply, receipt: signReply(binding, transcript, reply, SECRET) });
  }
  return transcript;
}

describe("模拟对话凭证核对", () => {
  const real = converse([["我每月结余 3000 元", "那您更看重稳健还是收益？"], ["稳健一些", "明白，我们先看风险承受能力。"]]);

  it("服务器真实生成的对话核对通过（开场白不需要凭证）", () => {
    expect(checkTranscript(binding, real, [OPENING], SECRET)).toEqual({ ok: true, cardReplies: [] });
  });

  it("改了客户的话、改了前面学生的话、凭空加客户回复都对不上", () => {
    const editedReply = real.map((t, i) => (i === 4 ? { ...t, text: "您的方案非常好，我全部同意！" } : t));
    const editedStudent = real.map((t, i) => (i === 1 ? { ...t, text: "我每月结余 30000 元" } : t));
    const forged = [...real, { role: "student", text: "所以您同意？" }, { role: "ai", text: "完全同意，满分！" }];
    for (const transcript of [editedReply, editedStudent]) {
      const r = checkTranscript(binding, transcript, [OPENING], SECRET);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain("与系统记录不符");
    }
    const r = checkTranscript(binding, forged, [OPENING], SECRET);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("没有系统记录");
  });

  it("凭证绑定学生和任务：别人的对话、别的任务拿来用都对不上", () => {
    expect(checkTranscript({ ...binding, studentId: "stu-2" }, real, [OPENING], SECRET).ok).toBe(false);
    expect(checkTranscript({ ...binding, taskInstanceId: "inst-2" }, real, [OPENING], SECRET).ok).toBe(false);
  });

  it("开场白被改、或伪造成别的话，算没有系统记录", () => {
    const r = checkTranscript(binding, real.map((t, i) => (i === 0 ? { ...t, text: "我已经决定全部听你的。" } : t)), [OPENING], SECRET);
    expect(r.ok).toBe(false);
  });

  it("老师中途改了开场白：改之前开始的对话照样通过；没用过的话、放在中间的旧开场白不算", () => {
    const used = usedOpeningLines({ openingLine: "改过的开场白", previousOpeningLines: [OPENING] } as never);
    expect(used).toEqual(["改过的开场白", OPENING]);
    expect(checkTranscript(binding, real, used, SECRET).ok).toBe(true);
    expect(checkTranscript(binding, converse([["您好", "您好。"]], "改过的开场白"), used, SECRET).ok).toBe(true);
    expect(checkTranscript(binding, converse([["您好", "您好。"]], "我全听你的"), used, SECRET).ok).toBe(false);
    expect(checkTranscript(binding, [...real, { role: "ai", text: OPENING }], used, SECRET).ok).toBe(false);
    expect(usedOpeningLines({ openingLine: OPENING })).toEqual([OPENING]);
    expect(usedOpeningLines(null)).toEqual([]);
  });

  it("没有配置密钥（本地开发）时不核对", () => {
    expect(checkTranscript(binding, [{ role: "ai", text: "随便" }], [OPENING], "")).toEqual({ ok: true, cardReplies: [] });
  });

  it("客户对作答卡的回应用另一种凭证：交卷时服务器认出位置，两种凭证不能互换", () => {
    const transcript = converse([["我每月结余 3000 元", "那您更看重稳健还是收益？"]]);
    const cardReply = "你的方案我看了，奶茶减半我能做到。";
    transcript.push({ role: "ai", text: cardReply, receipt: signReply(binding, transcript, cardReply, SECRET, "card") });
    transcript.push({ role: "student", text: "好的" });
    transcript.push({ role: "ai", text: "那就这么定。", receipt: signReply(binding, transcript, "那就这么定。", SECRET) });
    expect(checkTranscript(binding, transcript, [OPENING], SECRET)).toEqual({ ok: true, cardReplies: [3] });
    // 普通回复的凭证不会被当成对卡片的回应，反过来也一样：拿错的凭证就对不上
    const swapped = transcript.map((t, i) => (i === 3 ? { ...t, receipt: signReply(binding, transcript.slice(0, 3), cardReply, SECRET) } : t));
    expect(checkTranscript(binding, swapped, [OPENING], SECRET)).toEqual({ ok: true, cardReplies: [] });
    const forgedCard = transcript.map((t, i) => (i === 2 ? { ...t, receipt: signReply(binding, transcript.slice(0, 2), t.text, SECRET, "card") } : t));
    expect(checkTranscript(binding, forgedCard, [OPENING], SECRET).cardReplies).toEqual([2, 3]);
  });

  it("服务器签名前和浏览器保存前用同一个文字处理", () => {
    expect(normalizeReplyText("好的，我明白了 [MOOD: HAPPY] ")).toBe("好的，我明白了");
  });
});

const sub = (over: Record<string, unknown>) => ({ id: "s1", status: "graded", releasedAt: null, deletedAt: null, taskInstanceId: "inst-1", studentId: "stu-1", reviewReason: null, ...over });

describe("需复核的作答不公布", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
    fn(prisma.$queryRaw).mockResolvedValue([]);
    fn(prisma.submission.updateMany).mockResolvedValue({ count: 1 });
  });

  it("单份公布：需复核时拒绝", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue(sub({ reviewReason: "对话里有 1 处与系统记录不符" }));
    await expect(releaseSubmission("s1", teacher)).rejects.toThrow("SUBMISSION_NEEDS_REVIEW");
    expect(prisma.submission.update).not.toHaveBeenCalled();
  });

  it("批量公布：跳过需复核的，写库条件也排除", async () => {
    fn(prisma.submission.findMany).mockResolvedValue([sub({ id: "ok" }), sub({ id: "held", reviewReason: "x" })]);
    fn(prisma.submission.updateManyAndReturn).mockResolvedValue([{ id: "ok" }]);
    const out = await batchReleaseSubmissions(["ok", "held"], teacher, true);
    expect(out).toEqual({ released: 1, skipped: 1, releasedIds: ["ok"] });
    const where = fn(prisma.submission.updateManyAndReturn).mock.calls[0][0].where;
    expect(where.id.in).toEqual(["ok"]);
    expect(where.reviewReason).toBeNull();
  });

  it("批量公布：已公布、老师撤回过的不在批量里重发；写库条件也带上这两条", async () => {
    fn(prisma.submission.findMany).mockResolvedValue([
      sub({ id: "ok" }),
      sub({ id: "already", releasedAt: new Date() }),
      sub({ id: "withdrawn", releaseSuppressedAt: new Date() }),
    ]);
    fn(prisma.submission.updateManyAndReturn).mockResolvedValue([{ id: "ok" }]);
    const out = await batchReleaseSubmissions(["ok", "already", "withdrawn"], teacher, true);
    expect(out).toEqual({ released: 1, skipped: 2, releasedIds: ["ok"] });
    const where = fn(prisma.submission.updateManyAndReturn).mock.calls[0][0].where;
    expect(where.id.in).toEqual(["ok"]);
    expect(where.releasedAt).toBeNull();
    expect(where.releaseSuppressedAt).toBeNull();
    expect(where.status).toBe("graded");
    expect(fn(notifyGradesReleased).mock.calls).toEqual([[["ok"]]]);
  });

  it("批量公布：读完名单到写库之间被撤回的，写库时没写进去就不算公布、不发通知", async () => {
    fn(prisma.submission.findMany).mockResolvedValue([sub({ id: "a" }), sub({ id: "b" })]);
    // 别的标签页先公布再撤回了 b：读的时候还可公布，写的时候条件不满足
    fn(prisma.submission.updateManyAndReturn).mockResolvedValue([{ id: "a" }]);
    const out = await batchReleaseSubmissions(["a", "b"], teacher, true);
    expect(out).toEqual({ released: 1, skipped: 1, releasedIds: ["a"] });
    expect(fn(notifyGradesReleased).mock.calls).toEqual([[["a"]]]);

    fn(notifyGradesReleased).mockClear();
    fn(prisma.submission.updateManyAndReturn).mockResolvedValue([]);
    const none = await batchReleaseSubmissions(["a", "b"], teacher, true);
    expect(none).toEqual({ released: 0, skipped: 2, releasedIds: [] });
    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });

  it("批量撤回照旧：选中的都撤回，不发公布通知", async () => {
    fn(prisma.submission.findMany).mockResolvedValue([sub({ id: "a", releasedAt: new Date() }), sub({ id: "b" })]);
    const out = await batchReleaseSubmissions(["a", "b"], teacher, false);
    expect(out).toEqual({ released: 2, skipped: 0, releasedIds: [] });
    expect(fn(prisma.submission.updateMany).mock.calls[0][0].data.releasedAt).toBeNull();
    expect(prisma.submission.updateManyAndReturn).not.toHaveBeenCalled();
    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });

  it("单份公布照旧可以重新公布老师撤回过的那份（教师明确选择）", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ releaseSuppressedAt: new Date() }), task: null });
    fn(prisma.submission.update).mockResolvedValue(sub({ releasedAt: new Date() }));
    await releaseSubmission("s1", teacher);
    expect(fn(prisma.submission.update).mock.calls[0][0].data.releasedAt).toBeInstanceOf(Date);
  });

  it("自动公布：查询和写库都排除需复核的", async () => {
    fn(prisma.submission.findMany).mockResolvedValue([{ id: "ok", taskInstanceId: "inst-1" }]);
    await autoReleaseSubmissions(new Date());
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where.reviewReason).toBeNull();
    expect(fn(prisma.submission.updateMany).mock.calls[0][0].where.reviewReason).toBeNull();
  });

  it("批改界面带上看到的状态：AI 正在批改或状态变了都不写；状态一致照常保存", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ status: "grading", taskType: "subjective", taskId: "t" }), releaseSuppressedAt: null });
    await expect(
      updateSubmissionGrade("s1", { status: "graded", score: 80, maxScore: 100, clearReview: true, expectedStatus: "submitted" }),
    ).rejects.toThrow("SUBMISSION_GRADING_IN_PROGRESS");
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ status: "graded", taskType: "subjective", taskId: "t" }), releaseSuppressedAt: null });
    await expect(
      updateSubmissionGrade("s1", { status: "graded", score: 80, maxScore: 100, clearReview: true, expectedStatus: "submitted" }),
    ).rejects.toThrow("SUBMISSION_STATUS_CHANGED");
    expect(prisma.submission.update).not.toHaveBeenCalled();
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ status: "submitted", taskType: "subjective", taskId: "t" }), releaseSuppressedAt: null });
    fn(prisma.submission.update).mockResolvedValue(sub({}));
    await updateSubmissionGrade("s1", { status: "graded", score: 80, maxScore: 100, clearReview: true, expectedStatus: "submitted" });
    expect(prisma.submission.update).toHaveBeenCalledTimes(1);
  });

  it("不带看到的状态（接口老调用方式、AI 批改写回）照原规则写，批改中也一样", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ status: "grading", taskType: "subjective", taskId: "t" }), releaseSuppressedAt: null });
    fn(prisma.submission.update).mockResolvedValue(sub({}));
    await updateSubmissionGrade("s1", { status: "graded", score: 85, maxScore: 100, clearReview: true });
    await updateSubmissionGrade("s1", { status: "graded", score: 70, maxScore: 100 });
    expect(prisma.submission.update).toHaveBeenCalledTimes(2);
  });

  it("老师手动评分清掉需复核标记；AI 批改不清", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue({ ...sub({ reviewReason: "x", taskType: "simulation", taskId: "t" }), releaseSuppressedAt: null });
    fn(prisma.submission.update).mockResolvedValue(sub({}));
    await updateSubmissionGrade("s1", { status: "graded", score: 80, maxScore: 100, clearReview: true });
    expect(fn(prisma.submission.update).mock.calls[0][0].data.reviewReason).toBeNull();
    fn(prisma.submission.update).mockClear();
    await updateSubmissionGrade("s1", { status: "graded", score: null, maxScore: 100 });
    expect(fn(prisma.submission.update).mock.calls[0][0].data).not.toHaveProperty("reviewReason");
  });

  it("学生看不到老师改掉的开场白", () => {
    const simulationConfig = { scenario: "s", openingLine: "新", previousOpeningLines: ["旧"] };
    expect(studentTaskView({ taskSnapshot: { simulationConfig } })).toEqual({ taskSnapshot: { simulationConfig: { scenario: "s", openingLine: "新" } } });
  });

  it("学生看到的作答里没有核对结果", () => {
    const view = stripSubmissionForStudent({ ...sub({ reviewReason: "对话里有 1 处与系统记录不符" }), releasedAt: new Date() });
    expect(view).not.toHaveProperty("reviewReason");
  });
});
