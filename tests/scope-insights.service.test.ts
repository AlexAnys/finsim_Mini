import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    analysisReport: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    taskInstance: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    submission: { findMany: vi.fn() },
    scoringCriterion: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/services/ai.service", () => ({
  aiGenerateJSON: vi.fn(),
}));

vi.mock("@/lib/services/analytics-v2.service", () => ({
  getAnalyticsV2Diagnosis: vi.fn(),
  isRiskChapter: vi.fn(),
}));

import { getAnalyticsV2Diagnosis } from "@/lib/services/analytics-v2.service";
import { prisma } from "@/lib/db/prisma";
import { aiGenerateJSON } from "@/lib/services/ai.service";
import { __clearAiThrottleState } from "@/lib/services/ai-throttle.service";
import {
  computeScopeHash,
  getScopeSimulationInsights,
  getScopeTeachingAdvice,
  type ScopeKey,
} from "@/lib/services/scope-insights.service";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  __clearAiThrottleState();
  mk(prisma.analysisReport.findFirst).mockResolvedValue(null);
  mk(prisma.analysisReport.create).mockResolvedValue({ id: "ar-1" });
  mk(prisma.analysisReport.update).mockResolvedValue({ id: "ar-1" });
  mk(prisma.scoringCriterion.findMany).mockResolvedValue([]);
});

describe("computeScopeHash", () => {
  it("produces a stable hash for the same scope regardless of property order", () => {
    const a: ScopeKey = {
      courseId: "c-1",
      classIds: ["x", "y"],
      taskType: "simulation",
    };
    const b: ScopeKey = {
      taskType: "simulation",
      classIds: ["x", "y"],
      courseId: "c-1",
    };
    expect(computeScopeHash(a)).toBe(computeScopeHash(b));
  });

  it("normalizes classIds order before hashing", () => {
    const sorted = computeScopeHash({ courseId: "c-1", classIds: ["a", "b", "c"] });
    const reversed = computeScopeHash({ courseId: "c-1", classIds: ["c", "a", "b"] });
    expect(sorted).toBe(reversed);
  });

  it("produces different hashes for different courses", () => {
    expect(computeScopeHash({ courseId: "c-1" })).not.toBe(
      computeScopeHash({ courseId: "c-2" }),
    );
  });

  it("includes optional filters in the hash", () => {
    expect(computeScopeHash({ courseId: "c-1" })).not.toBe(
      computeScopeHash({ courseId: "c-1", chapterId: "ch-1" }),
    );
  });
});

describe("getScopeSimulationInsights — heuristic highlights", () => {
  it("limits highlights to top-N with per-task cap", async () => {
    mk(prisma.taskInstance.findMany).mockResolvedValue([
      { id: "inst-1", title: "客户对话 A" },
      { id: "inst-2", title: "客户对话 B" },
    ]);
    mk(prisma.submission.findMany).mockResolvedValue([
      buildGradedSubmission({ id: "s1", instId: "inst-1", studentId: "u1", studentName: "Alice", score: 95 }),
      buildGradedSubmission({ id: "s2", instId: "inst-1", studentId: "u2", studentName: "Bob", score: 92 }),
      buildGradedSubmission({ id: "s3", instId: "inst-1", studentId: "u3", studentName: "Carl", score: 90 }),
      buildGradedSubmission({ id: "s4", instId: "inst-2", studentId: "u4", studentName: "Dora", score: 88 }),
      buildGradedSubmission({ id: "s5", instId: "inst-2", studentId: "u5", studentName: "Erin", score: 80 }),
      buildGradedSubmission({ id: "s6", instId: "inst-2", studentId: "u6", studentName: "Finn", score: 75 }),
    ]);
    mk(aiGenerateJSON).mockResolvedValue({ commonIssues: [] });

    const result = await getScopeSimulationInsights(
      { courseId: "course-1" },
      { teacherId: "t-1" },
    );

    expect(result.highlights.length).toBeLessThanOrEqual(4);
    const perTaskCount = new Map<string, number>();
    for (const h of result.highlights) {
      perTaskCount.set(h.taskInstanceId, (perTaskCount.get(h.taskInstanceId) ?? 0) + 1);
    }
    for (const count of perTaskCount.values()) {
      expect(count).toBeLessThanOrEqual(2);
    }
    expect(result.highlights[0].normalizedScore).toBe(95);
  });

  it("reports no common issue (not a placeholder issue) when every rubric score is at least 60% (audit 4-11)", async () => {
    mk(prisma.taskInstance.findMany).mockResolvedValue([{ id: "inst-1", title: "客户对话 A" }]);
    mk(prisma.submission.findMany).mockResolvedValue([
      buildGradedSubmission({ id: "s1", instId: "inst-1", studentId: "u1", studentName: "Alice", score: 80,
        rubricBreakdown: [{ criterionId: "c1", criterionName: "需求分析", score: 8, maxScore: 10, comment: "" }] }),
    ]);

    const result = await getScopeSimulationInsights({ courseId: "course-1" }, { teacherId: "t-1" });

    expect(result.commonIssues).toEqual([]);
    expect(result.source).not.toBe("fallback");
    expect(aiGenerateJSON).not.toHaveBeenCalled();
  });

  it("returns empty arrays when no graded submissions exist", async () => {
    mk(prisma.taskInstance.findMany).mockResolvedValue([{ id: "inst-1", title: "x" }]);
    mk(prisma.submission.findMany).mockResolvedValue([]);

    const result = await getScopeSimulationInsights({ courseId: "course-1" });

    expect(result.highlights).toEqual([]);
    expect(result.commonIssues).toEqual([]);
    expect(result.source).toBe("fresh");
  });
});

describe("getScopeSimulationInsights — LLM fallback", () => {
  it("returns fallback commonIssues when AI throws", async () => {
    mk(prisma.taskInstance.findMany).mockResolvedValue([{ id: "inst-1", title: "客户对话" }]);
    mk(prisma.submission.findMany).mockResolvedValue([
      buildGradedSubmission({
        id: "s1",
        instId: "inst-1",
        studentId: "u1",
        studentName: "Alice",
        score: 30,
        rubricBreakdown: [
          { criterionId: "crit-1", criterionName: "需求澄清", score: 1, maxScore: 5, comment: "" },
          { criterionId: "crit-2", criterionName: "风险解释", score: 2, maxScore: 5, comment: "" },
        ],
      }),
    ]);
    mk(aiGenerateJSON).mockRejectedValue(new Error("LLM_DOWN"));

    const result = await getScopeSimulationInsights(
      { courseId: "course-1" },
      { teacherId: "t-1" },
    );

    expect(result.source).toBe("fallback");
    expect(result.commonIssues.length).toBeGreaterThan(0);
    expect(result.notice).toBeTruthy();
  });

  it("returns cache hit on second invocation", async () => {
    const cached = {
      generatedAt: new Date().toISOString(),
      highlights: [],
      commonIssues: [],
      source: "fresh",
      notice: null,
    };
    mk(prisma.analysisReport.findFirst).mockResolvedValue({
      scopeSummary: cached,
      createdAt: new Date(),
    });

    const result = await getScopeSimulationInsights({ courseId: "course-1" });

    expect(result.source).toBe("cache");
    expect(prisma.analysisReport.create).not.toHaveBeenCalled();
  });
});

describe("getScopeSimulationInsights — scope-aware force cooldown", () => {
  // 换范围（不同 scopeHash）后强制重新生成不应被冷却拦截；
  // 同范围 60s 内强制重新生成仍须被拦（保留 anti-spam）。
  beforeEach(() => {
    // 范围内无实例 → fresh 路径提前返回空，无需 mock AI。
    mk(prisma.taskInstance.findMany).mockResolvedValue([]);
    mk(prisma.submission.findMany).mockResolvedValue([]);
  });

  it("does NOT throw cooldown when the SAME teacher forces a refresh on a DIFFERENT scope", async () => {
    await getScopeSimulationInsights(
      { courseId: "course-1" },
      { forceFresh: true, teacherId: "t-1" },
    );
    await expect(
      getScopeSimulationInsights(
        { courseId: "course-2" },
        { forceFresh: true, teacherId: "t-1" },
      ),
    ).resolves.toBeDefined();
  });

  it("STILL throws cooldown when the SAME teacher forces a refresh on the SAME scope within 60s", async () => {
    await getScopeSimulationInsights(
      { courseId: "course-1" },
      { forceFresh: true, teacherId: "t-1" },
    );
    await expect(
      getScopeSimulationInsights(
        { courseId: "course-1" },
        { forceFresh: true, teacherId: "t-1" },
      ),
    ).rejects.toThrow(/AI_FEATURE_COOLDOWN/);
  });
});

interface BuildGradedOpts {
  id: string;
  instId: string;
  studentId: string;
  studentName: string;
  score: number;
  rubricBreakdown?: Array<{
    criterionId: string;
    criterionName: string;
    score: number;
    maxScore: number;
    comment?: string;
  }>;
}

function buildGradedSubmission(opts: BuildGradedOpts) {
  return {
    id: opts.id,
    studentId: opts.studentId,
    taskInstanceId: opts.instId,
    score: opts.score,
    maxScore: 100,
    student: { id: opts.studentId, name: opts.studentName },
    simulationSubmission: {
      transcript: [
        { role: "assistant", text: "我希望产品收益率高一些。" },
        {
          role: "student",
          text: "我先了解一下您的现金流情况，再给出风险与配置的建议。这样可以避免短期流动性紧张。",
        },
      ],
      evaluation: opts.rubricBreakdown
        ? { rubricBreakdown: opts.rubricBreakdown }
        : null,
    },
  };
}

describe("学情汇总去标识", () => {
  const scope = { courseId: "course-1", classIds: ["class-1"], chapterId: "ch-1" };
  const name = "同名样本甲";
  const rosterName = "补录样本乙";
  const noScoreName = "缺分样本丙";
  const ids = Array.from({ length: 17 }, (_, i) => `ec276c60-7822-4d27-a954-142f2e2f${String(i).padStart(4, "0")}`);
  const submissions = ids.slice(0, 6).map((studentId, i) => {
    const row = buildGradedSubmission({
      id: studentId.replace("ec276c60", "ac276c61"),
      instId: "inst-1", studentId, studentName: i === 5 ? rosterName : name, score: 35,
      rubricBreakdown: [
        { criterionId: "c1", criterionName: "需求澄清", score: 1, maxScore: 5, comment: `${name}与${rosterName}、${noScoreName}需练习。${studentId}` },
        { criterionId: "c2", criterionName: "风险解释", score: 2, maxScore: 5, comment: name },
      ],
    });
    row.simulationSubmission.transcript[1].text = i ? `${name}作答，编号为${row.id}` : `${"问".repeat(199)}${name}的意见`;
    return row;
  });

  function sentPrompt() {
    expect(aiGenerateJSON).toHaveBeenCalledTimes(1);
    const [, , system, user] = mk(aiGenerateJSON).mock.calls[0];
    const sent = system + user;
    for (const raw of [name, rosterName, noScoreName, ...ids, ...submissions.map((s) => s.id)]) {
      expect(sent).not.toContain(raw);
    }
    expect(sent).toContain("学生S01");
    expect(sent).toContain("学生S02");
    return sent;
  }

  beforeEach(() => {
    mk(prisma.taskInstance.findMany).mockResolvedValue([{ id: "inst-1", title: "客户对话" }]);
    mk(prisma.submission.findMany).mockResolvedValue([...submissions, {
      ...submissions[0], id: "no-score", score: null, studentId: ids[6], student: { id: ids[6], name: noScoreName },
    }]);
  });

  function answerWith(payload: unknown) {
    mk(aiGenerateJSON).mockImplementationOnce(async (_feature, _teacher, _system, _user, schema) => schema.parse(payload));
  }

  it("共性问题的对话在 200 字处不把学生S12 截成学生S1", async () => {
    const rows = ids.slice(0, 12).map((studentId, i) => buildGradedSubmission({
      id: `sub-${i}`, instId: "inst-1", studentId, studentName: `样本${i + 1}号`, score: 35,
      rubricBreakdown: [{ criterionId: "c1", criterionName: "提问", score: 1, maxScore: 5 }],
    }));
    const prefix = "问".repeat(196);
    rows[0].simulationSubmission.transcript[1].text = prefix + "样本12号的预算";
    mk(prisma.submission.findMany).mockResolvedValueOnce(rows);
    answerWith({ commonIssues: [{
      title: "提问", description: "学生S02需要练习", frequency: 1, relatedCriterion: "提问", evidenceIds: ["EV02"],
    }] });
    const result = await getScopeSimulationInsights(scope, { teacherId: "t-1" });
    const sent = sentPrompt();
    expect(sent).toContain(`"transcriptExcerpt": "${prefix}"`);
    expect(sent).not.toContain("样本12号");
    expect(result.commonIssues[0].description).toBe("样本2号需要练习");
  });

  it("只接收已发出的同维度证据，按编号区分同名，人数仍用全部低分者", async () => {
    const issue = { title: "学生S02的问题", description: "学生S02需要指导 EV02", frequency: 99 };
    answerWith({ commonIssues: [
      { ...issue, relatedCriterion: "需求澄清", evidenceIds: ["EV02", "EV02", "EV06", "EV99"] },
      { ...issue, relatedCriterion: "未知", evidenceIds: ["EV99", "EV06", "EV03"] },
      { ...issue, relatedCriterion: "风险解释", evidenceIds: ["EV01"] },
      { ...issue, relatedCriterion: "未知", evidenceIds: ["EV99"] },
    ] });
    const result = await getScopeSimulationInsights(scope, { teacherId: "t-1" });
    const sent = sentPrompt();
    expect(sent).toContain('"evidenceId": "EV10"');
    expect(sent).not.toContain("问同"); // 200 字处截断之前须先替换名字
    expect(result.source).toBe("fresh");
    expect(result.commonIssues).toHaveLength(3);
    const [first, second, third] = result.commonIssues;
    expect(first).toMatchObject({
      title: `${name}的问题`, description: expect.stringContaining(name), frequency: 6,
      evidence: [{ studentId: ids[1], studentName: name, submissionId: submissions[1].id }],
    });
    expect(second.relatedCriterion).toBe("风险解释");
    expect(second.evidence.map((e) => e.studentId)).toEqual([ids[0]]);
    expect(third.evidence.map((e) => e.studentId)).toEqual(ids.slice(0, 5));
    expect(JSON.stringify(result)).not.toMatch(/学生S\d+|EV\d+/);
  });

  it("模型给出的问题全无有效依据时显示原有失败提示", async () => {
    answerWith({ commonIssues: [
      { title: "不可信", description: "无证据", frequency: 0, relatedCriterion: "未知", evidenceIds: ["EV99"] },
    ] });
    const result = await getScopeSimulationInsights(scope, { teacherId: "t-1" });
    expect(result.source).toBe("fallback");
    expect(result.notice).toBeTruthy();
    expect(result.commonIssues[0].relatedCriterion).toBe("需求澄清");
  });

  it("共性问题点到、但排不进前 15 名干预名单的学生，发出时脱敏，老师看到的仍是姓名，关注群体也列得出；没发出过的代号不点名", async () => {
    mk(prisma.analysisReport.findFirst).mockResolvedValue({
      id: "cached", createdAt: new Date(), scopeSummary: {
        generatedAt: new Date().toISOString(), highlights: [], commonIssues: [{
          title: `${name}和${rosterName}`, description: `${rosterName}需要练习 ${ids[16]} ${submissions[0].id}`, frequency: 2,
          relatedCriterion: "风险解释", evidence: [],
        }],
      },
    });
    mk(prisma.user.findMany).mockResolvedValue([{ id: ids[16], name: rosterName }]);
    mk(getAnalyticsV2Diagnosis).mockResolvedValue({
      scope: { courseTitle: "模拟课", classIds: scope.classIds }, kpis: {}, chapterDiagnostics: [],
      studentInterventions: ids.slice(0, 16).map((studentId, i) => ({
        studentId, studentName: name, reason: "low_score", selectedScore: i, className: "测试班",
      })),
    });
    const goal = { point: "学生S02", evidence: "学生S01、学生S17和学生S16 EV01" };
    answerWith({
      knowledgeGoals: [goal], skillGoals: [goal], pedagogyAdvice: [{ method: goal.point, evidence: goal.evidence }],
      focusGroups: [{
        group: goal.point, action: goal.point, evidence: goal.evidence,
        studentAliases: ["学生S02", "学生S02", "学生S16", "学生S17", "学生S99"],
      }],
      nextSteps: [{ step: goal.point, evidence: goal.evidence }],
    });
    const result = await getScopeTeachingAdvice(scope, { teacherId: "t-1" });
    const sent = sentPrompt();
    expect(sent).toContain("学生S17需要练习");
    expect(sent).not.toContain("学生S16");
    // 发出去的数据用中文名称，AI 才不会把 studentInterventionsTop、low_score 这类英文名写给老师看
    const [, , , user] = mk(aiGenerateJSON).mock.calls[0];
    const input = JSON.parse(user.split("【输入数据】\n")[1].split("\n\n请输出")[0]);
    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) { keys.push(key); walk(inner); }
    };
    walk(input);
    expect(keys.filter((key) => /[A-Za-z]/.test(key))).toEqual([]);
    expect(JSON.stringify(input)).not.toMatch(/low_score|not_submitted|declining|null/);
    expect(input.需关注的学生[0]).toMatchObject({ 原因: "低掌握", "得分率（%）": 0 });
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { submissions: { some: {
        taskType: "simulation", taskInstance: {
          courseId: scope.courseId, classId: { in: scope.classIds }, chapterId: scope.chapterId,
          status: { not: "draft" }, taskType: "simulation",
        },
      } } },
      select: { id: true, name: true },
    });
    expect(result.source).toBe("fresh");
    expect(result.focusGroups[0]).toMatchObject({ studentIds: [ids[1], ids[16]], group: name, action: name });
    expect(result.knowledgeGoals[0].point).toBe(name);
    expect(result.knowledgeGoals[0].evidence).toContain(`${name}、${rosterName}和某学生`);
    expect(result.skillGoals[0].point).toBe(name);
    expect(result.pedagogyAdvice[0].method).toBe(name);
    expect(result.nextSteps[0].step).toBe(name);
    expect(JSON.stringify(result)).not.toMatch(/学生S\d+|EV\d+/);
  });
});
