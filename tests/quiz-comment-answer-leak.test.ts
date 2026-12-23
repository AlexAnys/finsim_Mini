/**
 * 老师关了「显示正确答案」：简答题的 AI 评语里带出的答案也不给学生看（负责人 2026-12-16，PR #68 的补全）。
 * 评语是 AI 自由写的，提示词里给了参考答案，所以公布前要对一下评语有没有把参考答案带出来。
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));

import { commentRevealsAnswer, studentSafeQuizComment } from "@/lib/utils/quiz-grade-comment";
import { stripSubmissionForStudent } from "@/lib/services/submission.service";

describe("commentRevealsAnswer：评语有没有把答案带出来", () => {
  const reveals = (comment: string, referenceAnswer?: string, studentAnswer?: string) =>
    commentRevealsAnswer({ comment, referenceAnswer, studentAnswer });

  it("提到「正确答案 / 参考答案 / 标准答案」就算", () => {
    expect(reveals("回答错误，正确答案: A")).toBe(true);
    expect(reveals("参考答案是“利滚利”，学生未答出要点。", "利滚利", "不知道")).toBe(true);
    expect(reveals("与标准答案相比缺少对风险的说明")).toBe(true);
    expect(reveals("The correct answer is compound interest.")).toBe(true);
  });

  it("评语含完整的参考答案（去掉空格标点后比较），学生自己没写出来", () => {
    expect(reveals("学生没有说明这是利滚利。", "利滚利", "每年利息一样")).toBe(true);
    expect(reveals("应该是 利，滚、利 才对", "利滚利", "单利")).toBe(true);
    expect(reveals("没有提到复利这个概念", "复利", "利息会变多")).toBe(true);
  });

  it("学生自己已经写出来的内容，评语复述不算带出答案", () => {
    expect(reveals("学生答出了利滚利，但没有举例。", "利滚利", "就是利滚利")).toBe(false);
    expect(reveals("提到了分散投资可以降低风险，表述清楚。", "分散投资可以降低风险，但不能消除系统性风险", "分散投资可以降低风险")).toBe(false);
  });

  it("和参考答案有一段较长的相同文字（学生没写过）也算", () => {
    const reference = "分散投资可以降低非系统性风险，但不能消除系统性风险";
    expect(reveals("学生只说了要多买几种，没有指出不能消除系统性风险这一点。", reference, "多买几种股票")).toBe(true);
  });

  it("参考答案分了几个要点：评语带出其中一个学生没写的要点也算", () => {
    const reference = "1. 分散风险；2. 长期持有；3. 定期定额";
    expect(reveals("只答了分散风险，还应提到长期持有。", reference, "可以分散风险")).toBe(true);
    expect(reveals("只答了分散风险，其他要点没有展开。", reference, "可以分散风险")).toBe(false);
    expect(reveals("还应提到长期持有。", "①分散风险②长期持有③定期定额", "可以分散风险")).toBe(true);
    expect(reveals("还应提到长期持有。", "分散风险 长期持有 定期定额", "可以分散风险")).toBe(true);
  });

  it("没带出答案的评语保留", () => {
    const reference = "货币今天的价值高于未来同等金额的价值，因为可以用于投资获得收益";
    expect(reveals("概念基本正确，但没有解释原因，建议结合例子说明。", reference, "今天的钱更值钱")).toBe(false);
    expect(reveals("未作答", reference, "")).toBe(false);
    expect(reveals("表述比较笼统，逻辑不够清楚。", "复利", "利息")).toBe(false);
  });

  it("并列的短要点：「、」「和」分开的每一个都认得出", () => {
    expect(reveals("还应提到安全性和收益性。", "流动性、安全性、收益性", "流动性")).toBe(true);
    expect(reveals("漏掉了损失补偿这一功能。", "风险转移和损失补偿", "风险转移")).toBe(true);
    expect(reveals("没有提到复利。", "单利、复利", "单利")).toBe(true);
    expect(reveals("首先应说清楚自己的理由。", "首先，保本；其次，增值", "不知道")).toBe(false);
  });

  it("题干里本来就有的词，评语复述不算；完整的参考答案照样算", () => {
    const prompt = "单利和复利，长期看哪个收益更高？";
    const check = (comment: string, referenceAnswer: string) => commentRevealsAnswer({ comment, referenceAnswer, prompt, studentAnswer: "不知道" });
    expect(check("没有说清单利的特点。", "复利高于单利，因为利息再生利息")).toBe(false);
    expect(check("应为复利。", "复利")).toBe(true);
  });

  it("同一个数字换了写法也认得出", () => {
    expect(reveals("结果是 1,157.63 元。", "1000×(1+5%)^3=1157.63", "1150")).toBe(true);
    expect(reveals("收益率是12.50%。", "12.5%", "10%")).toBe(true);
    expect(reveals("应得 3,215.50 元。", "3215.5元", "3000")).toBe(true);
  });

  it("一个字母或数字的答案：「是 / 为 / 选」后面的也算，分数和题数不算", () => {
    expect(reveals("正确结果是8%。", "8%", "6%")).toBe(true);
    expect(reveals("本题选A。", "A", "B")).toBe(true);
    expect(reveals("这题满分是5分，思路不对。", "5%", "3%")).toBe(false);
  });

  it("旧数据里不是文字的内容，不抛错", () => {
    expect(commentRevealsAnswer({ comment: "思路不对", referenceAnswer: 12 as never, studentAnswer: ["x"] as never, prompt: {} as never })).toBe(false);
  });

  it("很短的数字答案：整个数字出现才算，夹在别的数字里不算", () => {
    expect(reveals("计算有误，结果应为 12。", "12", "10")).toBe(true);
    expect(reveals("学生用了 2012 年的数据，计算过程有误。", "12", "10")).toBe(false);
    expect(reveals("算成了 120，多了一位。", "12", "120")).toBe(false);
    expect(reveals("应为12.5%", "12.5%", "12")).toBe(true);
    expect(reveals("答了 12.5，方向不对", "12", "12.5")).toBe(false);
    expect(reveals("结果应为1157.63元。", "1000×(1+5%)^3=1157.63", "1150")).toBe(true);
    expect(reveals("得 3 分，共 5 分。思路对，但缺少计算过程。", "1000×(1+5%)^3=1157.63", "1150")).toBe(false);
  });

  it("只有一个字的答案（如「是」）：只在被引号括起或「应答…」后面出现才算，不会把所有评语都遮掉", () => {
    expect(reveals("回答是错误的，理由也不充分。", "是", "否")).toBe(false);
    expect(reveals("这是一个常见的误解。", "是", "否")).toBe(false);
    expect(reveals("应回答“是”。", "是", "否")).toBe(true);
    expect(reveals("判断反了，应该答是", "是", "否")).toBe(true);
  });

  it("没有参考答案（或快照缺失）时只按关键字判断", () => {
    expect(reveals("回答不够具体，建议补充例子。")).toBe(false);
    expect(reveals("回答不够具体，建议补充例子。", "", "任意")).toBe(false);
    expect(reveals("见参考答案。")).toBe(true);
  });

  it("英文答案按整词比较", () => {
    expect(reveals("Should mention compound interest here.", "Compound Interest", "simple")).toBe(true);
    expect(reveals("The student adapted the idea well.", "apt", "x")).toBe(false);
  });
});

describe("studentSafeQuizComment：带出答案的评语按得分换成固定说法", () => {
  const leak = { comment: "参考答案是“利滚利”，学生未答出要点。", referenceAnswer: "利滚利", studentAnswer: "不知道" };

  it("0 分 →「回答有误」，部分得分 →「回答得不完整」，满分 →「回答正确」", () => {
    expect(studentSafeQuizComment({ ...leak, score: 0, maxScore: 5 })).toBe("回答有误");
    expect(studentSafeQuizComment({ ...leak, score: 2, maxScore: 5 })).toBe("回答得不完整");
    expect(studentSafeQuizComment({ ...leak, score: 5, maxScore: 5 })).toBe("回答正确");
    // 满分、没带出答案的照旧保留
    expect(studentSafeQuizComment({ comment: "表述完整，举例恰当。", referenceAnswer: "利滚利", studentAnswer: "利滚利", score: 5, maxScore: 5 })).toBe("表述完整，举例恰当。");
  });

  it("没带出答案的评语原样保留", () => {
    const comment = "概念基本正确，但没有解释原因。";
    expect(studentSafeQuizComment({ comment, referenceAnswer: "利滚利", studentAnswer: "利息", score: 2, maxScore: 5 })).toBe(comment);
  });

  it("没有分数信息时按答错处理", () => {
    expect(studentSafeQuizComment({ comment: "正确答案: A" })).toBe("回答有误");
  });
});

describe("stripSubmissionForStudent：成绩公布后，关了显示答案的测验", () => {
  const question = (id: string, correctAnswer: string) => ({ id, type: "short_answer", prompt: "题目", points: 5, correctAnswer, correctOptionIds: [] });
  const released = (showCorrectAnswer: boolean, snapshot = true) => {
    const task = {
      id: "task", taskName: "测验", taskType: "quiz",
      quizConfig: { showCorrectAnswer },
      quizQuestions: [question("q1", "利滚利"), question("q2", "利滚利"), question("q3", "分散投资可以降低非系统性风险"), question("q4", "利滚利"), question("q5", "A")],
    };
    return {
      status: "graded",
      releasedAt: new Date("2026-12-01T00:00:00Z"),
      score: 9,
      maxScore: 25,
      ...(snapshot ? { taskSnapshot: task, task } : { taskSnapshot: null, task: { id: "task", taskName: "测验", taskType: "quiz", quizConfig: { showCorrectAnswer } } }),
      quizSubmission: {
        answers: [
          { questionId: "q1", textAnswer: "不知道" },
          { questionId: "q2", textAnswer: "利息再生利息" },
          { questionId: "q3", textAnswer: "分散投资可以降低非系统性风险" },
          { questionId: "q4", textAnswer: "每年一样", grade: { score: 2, maxScore: 5, correct: false, comment: "没有说出利滚利" } },
          { questionId: "q5", selectedOptionIds: ["B"] },
        ],
        evaluation: {
          quizBreakdown: [
            { questionId: "q1", score: 0, maxScore: 5, correct: false, comment: "参考答案是“利滚利”，学生未答出要点。" },
            { questionId: "q2", score: 3, maxScore: 5, correct: false, comment: "意思接近，但表述不够准确，建议举例说明。" },
            { questionId: "q3", score: 5, maxScore: 5, correct: true, comment: "答出了分散投资可以降低非系统性风险，完整。" },
            { questionId: "q4", score: 2, maxScore: 5, correct: false, comment: "没有说出利滚利" },
            { questionId: "q5", score: 0, maxScore: 5, correct: false, comment: "回答错误，正确答案: A" },
          ],
        },
      },
    };
  };
  type View = ReturnType<typeof released>;
  const comments = (view: View) => view.quizSubmission.evaluation.quizBreakdown.map((item) => item.comment);

  it("带出答案的评语换掉，没带出的保留；原对象不变", () => {
    const input = released(false);
    const view = stripSubmissionForStudent(input) as unknown as View;
    expect(comments(view)).toEqual([
      "回答有误",
      "意思接近，但表述不够准确，建议举例说明。",
      "答出了分散投资可以降低非系统性风险，完整。",
      "回答得不完整",
      "回答有误",
    ]);
    expect(JSON.stringify(view)).not.toContain("利滚利");
    expect(input.quizSubmission.evaluation.quizBreakdown[0].comment).toContain("利滚利");
  });

  it("自适应测验作答记录里自带的评语（answers[].grade.comment）同样处理", () => {
    const view = stripSubmissionForStudent(released(false)) as unknown as View;
    expect(view.quizSubmission.answers[3]).toMatchObject({ textAnswer: "每年一样", grade: { score: 2, comment: "回答得不完整" } });
    expect(view.quizSubmission.answers[0]).toEqual({ questionId: "q1", textAnswer: "不知道" });
  });

  it("老师开着「显示正确答案」时评语照常", () => {
    const view = stripSubmissionForStudent(released(true)) as unknown as View;
    expect(comments(view)[0]).toBe("参考答案是“利滚利”，学生未答出要点。");
    expect(comments(view)[4]).toBe("回答错误，正确答案: A");
    expect(view.quizSubmission.answers[3].grade?.comment).toBe("没有说出利滚利");
  });

  it("快照缺失（老数据）时只按关键字判断", () => {
    const view = stripSubmissionForStudent(released(false, false)) as unknown as View;
    expect(comments(view)).toEqual([
      "回答有误",
      "意思接近，但表述不够准确，建议举例说明。",
      "答出了分散投资可以降低非系统性风险，完整。",
      "没有说出利滚利",
      "回答有误",
    ]);
  });

  it("成绩列表接口给的数据（task 已换成快照、没有单独的 quizQuestions 关联）结果一样", () => {
    const { task, ...row } = released(false);
    const fromList = stripSubmissionForStudent({ ...row, task: row.taskSnapshot ?? task }) as unknown as View;
    const fromDetail = stripSubmissionForStudent(released(false)) as unknown as View;
    expect(comments(fromList)).toEqual(comments(fromDetail));
  });
});
