import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { submission: { findUnique: vi.fn() } } }));
vi.mock("@/lib/services/submission.service", () => ({ updateSubmissionGrade: vi.fn(async () => ({})) }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/services/ai.service", () => ({ aiGenerateJSON: vi.fn(async () => ({ conceptTags: [] })), getLastAiRunMetadata: vi.fn(async () => null) }));
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "@/lib/db/prisma";
import { QuizRunner } from "@/components/quiz/quiz-runner";
import { quizAnswerRows } from "@/components/instance-detail/quiz-answers";
import { gradeSubmission } from "@/lib/services/grading.service";
import { updateSubmissionGrade } from "@/lib/services/submission.service";
import { answerText, quizOptions, trueFalseDraft, trueFalseLabel, trueFalseOptions } from "@/lib/utils/task-quiz-options";

// 判断题以前在作答页写死成 true / false，题目里存的是 A/B、T/F 或「正确/错误」，选对也判 0 分（2026-12-23 复查发现）。
const FORMATS = {
  "向导和题库：A/B": { options: [{ id: "A", text: "正确" }, { id: "B", text: "错误" }], right: "A", wrong: "B" },
  "导入题目：T/F": { options: [{ id: "T", text: "对" }, { id: "F", text: "错" }], right: "T", wrong: "F" },
  "种子数据：正确/错误": { options: [{ label: "正确", content: "正确" }, { label: "错误", content: "错误" }], right: "正确", wrong: "错误" },
};

async function grade(options: unknown, correct: string, selected: string) {
  const question = { id: "q1", type: "true_false", points: 2, prompt: "分散投资可以完全消除风险。", options, correctOptionIds: [correct] };
  vi.mocked(prisma.submission.findUnique).mockResolvedValue({
    id: "sub", status: "submitted", studentId: "student", taskType: "quiz", taskId: "task",
    task: { taskName: "测验", taskType: "quiz", quizQuestions: [question], quizConfig: { mode: "fixed" }, scoringCriteria: [] },
    quizSubmission: { answers: [{ questionId: "q1", selectedOptionIds: [selected] }] },
    taskInstance: { createdBy: "teacher", releaseMode: "auto", autoReleaseAt: null },
  } as never);
  await gradeSubmission("sub");
  return vi.mocked(updateSubmissionGrade).mock.calls.map((call) => call[1]).find((r) => r.status === "graded")?.score;
}

beforeEach(() => { vi.clearAllMocks(); });

describe("判断题：选对得分，选错不得分", () => {
  for (const [name, { options, right, wrong }] of Object.entries(FORMATS)) {
    it(`${name}：作答页给出的选项名就是答案用的那一套`, async () => {
      expect(trueFalseOptions(options).map((o) => o.label)).toEqual([right, wrong]);
      expect(await grade(options, right, right)).toBe(2);
      vi.clearAllMocks();
      expect(await grade(options, right, wrong)).toBe(0);
    });
    it(`${name}：旧页面交上来的 true / false 也判得对`, async () => {
      expect(await grade(options, right, "true")).toBe(2);
      vi.clearAllMocks();
      expect(await grade(options, right, "false")).toBe(0);
      vi.clearAllMocks();
      expect(await grade(options, wrong, "false")).toBe(2);
    });
  }
  // 导入和 AI 出的题有标准答案写 true / T / 对、选项却是另一套名字的
  for (const [options, key] of [
    [FORMATS["向导和题库：A/B"].options, "true"], [FORMATS["向导和题库：A/B"].options, "对"], [FORMATS["导入题目：T/F"].options, "true"],
    [FORMATS["种子数据：正确/错误"].options, "T"], [[{ id: "A", text: "说法正确。" }, { id: "B", text: "说法不对" }], "true"],
    [[], "T"], [null, "正确"], [null, "true"],
  ] as Array<[unknown, string]>) {
    it(`标准答案写成 ${key}、选项是 ${JSON.stringify(options)} 时也判得对`, async () => {
      const [right, wrong] = trueFalseOptions(options).map((o) => o.label);
      for (const [selected, score] of [[right, 2], [wrong, 0], ["true", 2], ["false", 0]] as const) {
        vi.clearAllMocks();
        expect([selected, await grade(options, key, selected)]).toEqual([selected, score]);
      }
    });
  }
  it("各种写法的「对」和「错」都认得出，不会认反", () => {
    const pairs = [
      ["真", "假"], ["成立", "不成立"], ["正确", "有误"], ["无误", "有误"], ["没错", "有错"], ["没有错误", "错误"], ["Correct", "Incorrect"], ["Right", "Wrong"],
      ["✅", "❌"], ["√", "×"], ["正确", "不完全正确"], ["对", "不完全对"], ["赞成", "反对"], ["正确，因为不是所有风险都能分散", "错误"], ["是的", "不是"], ["说法一", "说法二"], ["", ""],
    ];
    for (const [yes, no] of pairs) {
      const options = [{ id: "A", text: yes }, { id: "B", text: no }];
      expect([yes, trueFalseLabel("true", options), trueFalseLabel("false", options)]).toEqual([yes, "A", "B"]);
      if (yes === "说法一" || !yes) continue; // 认不出内容时按惯例第一项是「对」，反过来放就没法知道
      const reversed = [{ id: "A", text: no }, { id: "B", text: yes }];
      expect([yes, trueFalseLabel("true", reversed), trueFalseLabel("false", reversed)]).toEqual([yes, "B", "A"]);
    }
    expect(trueFalseOptions([{ id: "A", text: "" }, { id: "B", text: "" }]).map((o) => o.content)).toEqual(["正确", "错误"]);
    expect(trueFalseLabel("B", FORMATS["种子数据：正确/错误"].options)).toBe("错误");
  });
  it("判错时的评语写选项文字，不写作答页上没有的 A/B", async () => {
    await grade(FORMATS["向导和题库：A/B"].options, "A", "B");
    const saved = vi.mocked(updateSubmissionGrade).mock.calls.map((call) => call[1]).find((r) => r.status === "graded");
    expect((saved?.evaluation as { quizBreakdown: Array<{ comment: string }> }).quizBreakdown[0].comment).toBe("正确答案: 正确");
    expect(answerText("multiple_choice", ["A", "B"], [{ id: "A", text: "国债" }, { id: "B", text: "股票" }])).toBe("A. 国债；B. 股票");
  });
  it("上线前存的草稿换成题目的选项名；对不上的当没答，其他题不动", () => {
    const questions = [
      { id: "q1", type: "true_false", options: FORMATS["向导和题库：A/B"].options }, { id: "q2", type: "true_false", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }, { id: "C", text: "丙" }] },
      { id: "q3", type: "short_answer" }, { id: "q4", type: "true_false", options: null },
    ];
    expect(trueFalseDraft({ q1: "false", q2: "true", q3: "true", q4: "true" }, questions)).toEqual({ q1: "B", q3: "true", q4: "true" });
    expect(trueFalseDraft(undefined, questions)).toEqual({});
  });
  it("题目没存选项时仍有两项可选；认不出的选项名原样留着", () => {
    expect(trueFalseOptions(null)).toEqual([{ label: "true", content: "正确" }, { label: "false", content: "错误" }]);
    expect(trueFalseLabel("C", FORMATS["向导和题库：A/B"].options)).toBe("C");
    expect(quizOptions([{ text: "国债" }, { id: "", content: "股票" }])).toEqual([{ label: "A", content: "国债" }, { label: "B", content: "股票" }]);
  });
  it("作答页画出来的两个选项，交的是题目自己的选项名", () => {
    const page = renderToStaticMarkup(createElement(QuizRunner, {
      taskId: "t", taskInstanceId: "i", taskName: "测验", userId: "u",
      taskConfig: { timeLimit: null, mode: "practice", shuffleQuestions: false, showResult: true, questions: [{ id: "q1", type: "true_false", prompt: "分散投资能消除全部风险。", points: 1, options: FORMATS["向导和题库：A/B"].options }] } as never,
    }));
    expect([...page.matchAll(/role="radio"[^>]*value="([^"]*)"/g)].map((m) => m[1])).toEqual(["A", "B"]);
  });
});

describe("老师批改抽屉里的测验作答", () => {
  const questions = [
    { id: "q1", type: "single_choice", prompt: "哪种风险最低？", points: 1, options: [{ id: "A", text: "国债" }, { id: "B", text: "股票" }], correctOptionIds: ["A"] },
    { id: "q2", type: "multiple_choice", prompt: "哪些是固定收益？", points: 2, options: [{ label: "A", content: "国债" }, { label: "B", content: "股票" }, { label: "C", content: "定期存款" }], correctOptionIds: ["A", "C"] },
    { id: "q3", type: "true_false", prompt: "分散投资能消除全部风险。", points: 1, options: FORMATS["向导和题库：A/B"].options, correctOptionIds: ["B"] },
    { id: "q4", type: "short_answer", prompt: "什么是 72 法则？", points: 3, options: null, correctAnswer: "估算翻倍时间" },
    { id: "q5", type: "single_choice", prompt: "没答的题", points: 1, options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }], correctOptionIds: ["B"] },
  ];
  const answers = [
    { questionId: "q2", selectedOptionIds: ["A", "C"] },
    { questionId: "q1", selectedOptionIds: ["B"] },
    { questionId: "q3", selectedOptionIds: ["false"] },
    { questionId: "q4", textAnswer: "用 72 除以收益率" },
    { questionId: "q5", selectedOptionIds: [] },
  ];
  const rows = quizAnswerRows(questions, answers, [
    { questionId: "q1", score: 0, maxScore: 1, correct: false }, { questionId: "q4", score: 2, maxScore: 3, correct: false },
  ]);
  it("按题目顺序写出题目、学生选的内容和参考答案，答过的不显示成没答", () => {
    expect(rows.map((r) => [r.stem, r.answer, r.reference])).toEqual([
      ["哪种风险最低？", "B. 股票", "A. 国债"],
      ["哪些是固定收益？", "A. 国债；C. 定期存款", "A. 国债；C. 定期存款"],
      ["分散投资能消除全部风险。", "错误", "错误"],
      ["什么是 72 法则？", "用 72 除以收益率", "估算翻倍时间"],
      ["没答的题", "", "B. 乙"],
    ]);
  });
  it("带上每题得分；还没批改的不写分", () => {
    expect(rows[0]).toMatchObject({ score: 0, maxScore: 1, correct: false });
    expect(rows[3]).toMatchObject({ score: 2, maxScore: 3 });
    expect(rows[1]).toMatchObject({ score: null, maxScore: 2, correct: null });
  });
  it("题目已经改掉的旧作答照样列出来", () => {
    expect(quizAnswerRows([], [{ questionId: "gone", selectedOptionIds: ["A"] }], []).map((r) => r.answer)).toEqual(["A"]);
  });
});
