import { describe, it, expect } from "vitest";
import {
  allocationMatchesLastSent,
  allocationTotals,
  buildSubmitReview,
  describeAttempts,
  hasUnsettled,
  planSubmit,
  rowFingerprint,
  SENT_IN_FLIGHT_MS,
  submissionFingerprint,
  submittedMessageCount,
  type PendingSubmissions,
  type ReviewMessage,
  type SentSubmission,
} from "@/lib/simulation/submit-review";

const msg = (id: string, role: "student" | "ai", text: string): ReviewMessage => ({ id, role, text, timestamp: "2026-12-19T10:00:00Z" });
const noPending: PendingSubmissions = { mine: null, orphans: [], others: [], legacyRequestId: null };
const pendingWith = (over: Partial<PendingSubmissions>): PendingSubmissions => ({ ...noPending, ...over });

describe("buildSubmitReview（交卷预览摘要）", () => {
  it("轮次只数学生的回答，消息数含客户开场白；最近两次回答按先后", () => {
    const s = buildSubmitReview([
      msg("o", "ai", "开场"),
      msg("1", "student", "第一问"),
      msg("2", "ai", "答一"),
      msg("3", "student", "第二问"),
      msg("4", "ai", "答二"),
      msg("5", "student", "第三问"),
    ]);
    expect(s.turns).toBe(3);
    expect(s.messageCount).toBe(6);
    expect(s.recentAnswers.map((a) => [a.turn, a.message.text])).toEqual([[2, "第二问"], [3, "第三问"]]);
    expect(s.lastClientMessage?.text).toBe("答二");
    expect(s.clientWaiting).toBe(false);
  });

  it("客户最后一句在学生最后一次回答之后：提示还没回复", () => {
    const s = buildSubmitReview([msg("o", "ai", "开场"), msg("1", "student", "问"), msg("2", "ai", "您能说说风险吗？")]);
    expect(s.turns).toBe(1);
    expect(s.recentAnswers).toHaveLength(1);
    expect(s.lastClientMessage?.text).toBe("您能说说风险吗？");
    expect(s.clientWaiting).toBe(true);
  });

  it("空的占位消息不算；还没回答过时轮次为 0、不提示等回复", () => {
    const s = buildSubmitReview([msg("o", "ai", "开场"), msg("p", "ai", "   ")]);
    expect(s.turns).toBe(0);
    expect(s.messageCount).toBe(1);
    expect(s.recentAnswers).toEqual([]);
    expect(s.lastClientMessage?.text).toBe("开场");
    expect(s.clientWaiting).toBe(false);
  });
});

describe("describeAttempts（预览页的提交次数，只看不扣）", () => {
  it("限次：确认后算第几次；用完时标记不能再交", () => {
    expect(describeAttempts(0, 3)).toMatchObject({ exhausted: false, label: "确认后算第 1 次提交，最多 3 次" });
    expect(describeAttempts(2, 3)).toMatchObject({ exhausted: false, label: "确认后算第 3 次提交，最多 3 次" });
    expect(describeAttempts(3, 3)).toMatchObject({ exhausted: true, label: "3 次提交机会已用完，不能再交" });
  });

  it("不限次（null / 0）和读不到次数", () => {
    expect(describeAttempts(0, null)).toMatchObject({ allowed: null, exhausted: false, label: "还没交过，不限次数" });
    expect(describeAttempts(2, 0)).toMatchObject({ allowed: null, exhausted: false, label: "已交过 2 次，不限次数" });
    expect(describeAttempts(null, 3)).toBeNull();
  });
});

describe("配置摘要", () => {
  const sections = [
    { label: "资产配置", items: [{ label: "存款", value: 40 }, { label: "基金", value: 60 }] },
    { label: "保险", items: [{ label: "重疾", value: 30 }] },
  ];

  it("每组合计，标出没配满 100% 的组", () => {
    expect(allocationTotals(sections)).toEqual([
      { label: "资产配置", total: 100, balanced: true },
      { label: "保险", total: 30, balanced: false },
    ]);
  });

  it("和最后一次发给客户的版本比：一样 / 改过 / 没发过", () => {
    const sent = [{ label: "存款", value: 40 }, { label: "基金", value: 60 }, { label: "重疾", value: 30 }];
    expect(allocationMatchesLastSent(sections, sent)).toBe(true);
    expect(allocationMatchesLastSent(sections, [...sent.slice(0, 2), { label: "重疾", value: 20 }])).toBe(false);
    expect(allocationMatchesLastSent(sections, undefined)).toBeNull();
  });
});

describe("交卷回执核对（回执丢了能找回、改过之后不冒认）", () => {
  const transcript = [msg("o", "ai", "开场"), msg("1", "student", "先留应急金"), msg("2", "ai", "好的")];
  const assets = { sections: [{ label: "配置", items: [{ label: "存款", value: 40 }, { label: "基金", value: 60 }] }], snapshots: [] };
  const fp = submissionFingerprint({ transcript, assets });
  const sent: SentSubmission = { requestId: "req-1", fingerprint: fp, messageCount: 3, sentAt: 1_000_000 };
  const row = (requestId: string, n = 3) => ({
    requestId,
    submittedAt: "2026-12-19T10:03:00.000Z",
    simulationSubmission: { transcript: Array.from({ length: n }, (_, i) => ({ role: "ai", text: `第${i}条` })) },
  });

  it("指纹只看会交上去的内容：空占位不算，改字、改配置、改卡片都会变", () => {
    expect(submissionFingerprint({ transcript: [...transcript, msg("p", "ai", "")], assets })).toBe(fp);
    expect(submissionFingerprint({ transcript: [...transcript, msg("3", "student", "再补一句")], assets })).not.toBe(fp);
    expect(submissionFingerprint({ transcript, assets: { ...assets, sections: [{ label: "配置", items: [{ label: "存款", value: 50 }, { label: "基金", value: 50 }] }] } })).not.toBe(fp);
    expect(submissionFingerprint({ transcript, assets, card: { items: [] } })).not.toBe(fp);
    // 同样的内容换一个对象（刷新后从草稿读回来）指纹不变
    expect(submissionFingerprint(JSON.parse(JSON.stringify({ transcript, assets })))).toBe(fp);
  });

  // 服务器上一份和本机这一版内容一样的提交
  const sameRow = (requestId: string) => ({ requestId, submittedAt: "2026-12-19T10:05:00.000Z", simulationSubmission: { transcript, assets } });

  it("没有待确认的请求：按正常次数规则", () => {
    expect(planSubmit({ fingerprint: fp, pending: noPending, submissions: [row("other")], now: 2_000_000 })).toEqual({ action: { kind: "new" }, retire: [], earlier: null });
  });

  it("服务器收到了、内容没改：用原编号取回原回执，不算新的一次", () => {
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent }), submissions: [row("req-1")], now: 9_999_999 }).action).toEqual({ kind: "recover", requestId: "req-1" });
  });

  it("服务器收到的是改之前那一版：这个编号作废，说明哪一版算数，条数按服务器上的；要交现在这版得学生再确认（算新的一次）", () => {
    const changed = submissionFingerprint({ transcript: [...transcript, msg("3", "student", "补充"), msg("4", "ai", "嗯")], assets });
    expect(planSubmit({ fingerprint: changed, pending: pendingWith({ mine: sent }), submissions: [row("x"), row("req-1", 3)], now: 9_999_999 })).toEqual({
      action: { kind: "new" },
      retire: ["req-1"],
      earlier: { submittedAt: "2026-12-19T10:03:00.000Z", messageCount: 3 },
    });
  });

  it("服务器还没查到：内容没改就沿用原编号再发；改过且刚发出不久先等，过了等待期才作废", () => {
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent }), submissions: [], now: sent.sentAt + 1000 }).action).toEqual({ kind: "resend", requestId: "req-1", verifyServerContent: false });
    expect(planSubmit({ fingerprint: "changed", pending: pendingWith({ mine: sent }), submissions: [], now: sent.sentAt + 1000 })).toEqual({ action: { kind: "in_flight" }, retire: [], earlier: null });
    expect(planSubmit({ fingerprint: "changed", pending: pendingWith({ mine: sent }), submissions: [], now: sent.sentAt + SENT_IN_FLIGHT_MS + 1 })).toEqual({ action: { kind: "new" }, retire: ["req-1"], earlier: null });
  });

  it("同一账号另一个还开着的标签页交的这一版：不用它的编号、不作废它，这里也不再交（服务器上已有或还在路上都一样）", () => {
    const theirs: SentSubmission = { requestId: "req-b", fingerprint: fp, messageCount: 3, sentAt: 1_000_000 };
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ others: [theirs] }), submissions: [sameRow("req-b")], now: 9_999_999 })).toEqual({ action: { kind: "elsewhere" }, retire: [], earlier: null });
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ others: [theirs] }), submissions: [], now: 9_999_999 })).toEqual({ action: { kind: "elsewhere" }, retire: [], earlier: null });
    // 它交的是另一版：不相干，也不作废它；这里按正常规则
    const changed = submissionFingerprint({ transcript: [...transcript, msg("3", "student", "补充"), msg("4", "ai", "嗯")], assets });
    expect(planSubmit({ fingerprint: changed, pending: pendingWith({ others: [theirs] }), submissions: [sameRow("req-b")], now: 9_999_999 })).toEqual({ action: { kind: "new" }, retire: [], earlier: null });
  });

  it("自己这一版的编号已经在服务器上时，先找回它，不因为别的标签页也指着同一版就不找回", () => {
    const theirs: SentSubmission = { requestId: "req-b", fingerprint: fp, messageCount: 3, sentAt: 1_000_000 };
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent, others: [theirs] }), submissions: [row("req-1")], now: 9_999_999 }).action).toEqual({ kind: "recover", requestId: "req-1" });
  });

  it("服务器上已有一模一样的一份、没有哪条记录指着它（交它的页面已收到回执）：确认只取回那份，不多算", () => {
    expect(planSubmit({ fingerprint: fp, pending: noPending, submissions: [row("x"), sameRow("req-done")], now: 9_999_999 })).toEqual({ action: { kind: "already", requestId: "req-done" }, retire: [], earlier: null });
    // 自己的记录还没查到，但同一版已经在服务器上了：不再用自己的编号多交一份
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent }), submissions: [sameRow("req-done")], now: sent.sentAt + 1000 }).action).toEqual({ kind: "already", requestId: "req-done" });
  });

  it("已经关掉的标签页留下的记录可以接手：同一版就用它的编号找回或再发，收下的是之前那版就作废并说明", () => {
    const orphan = { tab: "tab-closed", sent: { requestId: "req-9", fingerprint: fp, messageCount: 3, sentAt: 1_000_000 } };
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ orphans: [orphan] }), submissions: [], now: 9_999_999 }).action).toEqual({ kind: "resend", requestId: "req-9", verifyServerContent: false });
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ orphans: [orphan] }), submissions: [row("req-9")], now: 9_999_999 }).action).toEqual({ kind: "recover", requestId: "req-9" });
    expect(planSubmit({ fingerprint: "changed", pending: pendingWith({ orphans: [orphan] }), submissions: [row("req-9", 3)], now: 9_999_999 })).toEqual({
      action: { kind: "new" },
      retire: ["req-9"],
      earlier: { submittedAt: "2026-12-19T10:03:00.000Z", messageCount: 3 },
    });
  });

  it("读不到服务器时：还有没核对清楚的记录（含别的标签页正在交的这一版）就不能新建编号", () => {
    expect(hasUnsettled(noPending, fp)).toBe(false);
    expect(hasUnsettled(pendingWith({ mine: sent }), "changed")).toBe(true);
    expect(hasUnsettled(pendingWith({ legacyRequestId: "legacy-1" }), fp)).toBe(true);
    expect(hasUnsettled(pendingWith({ orphans: [{ tab: "t", sent }] }), "changed")).toBe(true);
    expect(hasUnsettled(pendingWith({ others: [sent] }), fp)).toBe(true);
    expect(hasUnsettled(pendingWith({ others: [sent] }), "changed")).toBe(false);
  });

  it("服务器上的消息条数只数有字的", () => {
    expect(submittedMessageCount({ simulationSubmission: { transcript: [{ text: "a" }, { text: " " }, { text: "b" }] } })).toBe(2);
    expect(submittedMessageCount({ simulationSubmission: null })).toBeNull();
    expect(submittedMessageCount(undefined)).toBeNull();
  });
});

describe("旧版页面留下的待确认交卷（只有提交编号、没有版本记录）", () => {
  const transcript = [msg("o", "ai", "开场"), msg("1", "student", "先留应急金"), msg("2", "ai", "好的")];
  const assets = { sections: [{ label: "配置", items: [{ label: "存款", value: 40 }, { label: "基金", value: 60 }] }], snapshots: [] };
  // 本机草稿里的卡片：缺默认值的字段（status、sends）由收卷规则补上
  const localCard = { items: [{ category: "外卖", original: "1200", adjusted: "800", saved: "400", quote: "", motive: "", method: "" }], summary: { saved: "400", surplus: "", rate: "", gap: "" }, clientOpinion: "" };
  const fp = submissionFingerprint({ transcript, assets, card: localCard });
  // 服务器存下的那份：消息带时间、情绪等字段，配置的键顺序不同，卡片外面包了模板和核对结果
  const serverRow = (over: { transcript?: unknown; studentCard?: unknown } = {}) => ({
    requestId: "legacy-1",
    submittedAt: "2026-12-19T09:50:00.000Z",
    simulationSubmission: {
      transcript: transcript.map((m) => ({ ...m, mood: "NEUTRAL", receipt: "r" })),
      assets: { snapshots: [], sections: [{ items: [{ value: 40, label: "存款" }, { value: 60, label: "基金" }], label: "配置" }] },
      studentCard: { template: "spending", version: 1, config: {}, answer: { ...localCard, status: "draft", sends: [] }, check: null, checkedAt: "2026-12-19T09:50:01.000Z" },
      ...over,
    },
  });

  it("服务器存下的内容和本机草稿用同一口径比：一样的内容指纹相同，补过一句就不同；读不到对话记录就核实不了", () => {
    expect(rowFingerprint(serverRow())).toBe(fp);
    expect(rowFingerprint(serverRow({ transcript: transcript.slice(0, 2) }))).not.toBe(fp);
    expect(rowFingerprint({ requestId: "legacy-1", simulationSubmission: null })).toBeNull();
  });

  const legacy = pendingWith({ legacyRequestId: "legacy-1" });

  it("服务器上还查不到这个编号：核实不了，不当作没交过（沿用旧编号交，回执后再核对）", () => {
    expect(planSubmit({ fingerprint: fp, pending: legacy, submissions: [], now: 2_000_000 })).toEqual({
      action: { kind: "resend", requestId: "legacy-1", verifyServerContent: true },
      retire: [],
      earlier: null,
    });
  });

  it("服务器收下的就是现在这一版：取回原回执，不多算", () => {
    expect(planSubmit({ fingerprint: fp, pending: legacy, submissions: [serverRow()], now: 2_000_000 }).action).toEqual({ kind: "recover", requestId: "legacy-1" });
  });

  it("之后补答过、或者核对不了收下的是哪一版：都当作交的是之前那一版，改动留在草稿里", () => {
    const changed = submissionFingerprint({ transcript: [...transcript, msg("3", "student", "补充"), msg("4", "ai", "嗯")], assets, card: localCard });
    expect(planSubmit({ fingerprint: changed, pending: legacy, submissions: [serverRow()], now: 2_000_000 })).toEqual({
      action: { kind: "new" },
      retire: ["legacy-1"],
      earlier: { submittedAt: "2026-12-19T09:50:00.000Z", messageCount: 3 },
    });
    const unreadable = { requestId: "legacy-1", submittedAt: "2026-12-19T09:50:00.000Z", simulationSubmission: null };
    expect(planSubmit({ fingerprint: fp, pending: legacy, submissions: [unreadable], now: 2_000_000 })).toEqual({
      action: { kind: "new" },
      retire: ["legacy-1"],
      earlier: { submittedAt: "2026-12-19T09:50:00.000Z", messageCount: null },
    });
  });

  it("沿用旧编号交过、还没核对清楚（记录带着核对标记）：回执丢了也只认服务器上这个编号实际存下的内容，不拿本机指纹当证据", () => {
    const edited = submissionFingerprint({ transcript: [...transcript, msg("3", "student", "补充"), msg("4", "ai", "嗯")], assets, card: localCard });
    // 本机记录写的是补答后的 5 条，服务器按这个编号存的是旧版 3 条：不是同一版，改动保留
    const flagged: SentSubmission = { requestId: "legacy-1", fingerprint: edited, messageCount: 5, sentAt: 1_000_000, verifyServerContent: true };
    expect(planSubmit({ fingerprint: edited, pending: pendingWith({ mine: flagged }), submissions: [serverRow()], now: 9_999_999 })).toEqual({
      action: { kind: "new" },
      retire: ["legacy-1"],
      earlier: { submittedAt: "2026-12-19T09:50:00.000Z", messageCount: 3 },
    });
    // 没改过的草稿：服务器存的就是这一版，照常找回
    const same: SentSubmission = { ...flagged, fingerprint: fp, messageCount: 3 };
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: same }), submissions: [serverRow()], now: 9_999_999 }).action).toEqual({ kind: "recover", requestId: "legacy-1" });
    // 服务器上还查不到：不管过了多久都不当作没交上去，仍沿用这个编号、交后再核对
    expect(planSubmit({ fingerprint: edited, pending: pendingWith({ mine: flagged }), submissions: [], now: 9_999_999 }).action).toEqual({
      kind: "resend",
      requestId: "legacy-1",
      verifyServerContent: true,
    });
  });

  it("本机记录和旧编号都在：两个都核对；服务器上旧编号收下的就是这一版时找回它，不再用本机的新编号多交一份", () => {
    const sent: SentSubmission = { requestId: "req-new", fingerprint: fp, messageCount: 3, sentAt: 1_000_000 };
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent, legacyRequestId: "legacy-1" }), submissions: [serverRow()], now: 9_999_999 }).action).toEqual({ kind: "recover", requestId: "legacy-1" });
    // 旧编号还查不到：先用本机这一版自己的编号（同一版、同一编号，不多算）
    expect(planSubmit({ fingerprint: fp, pending: pendingWith({ mine: sent, legacyRequestId: "legacy-1" }), submissions: [], now: 9_999_999 }).action).toEqual({ kind: "resend", requestId: "req-new", verifyServerContent: false });
  });
});
