/** 学生正做着，老师改了任务：交卷被拒后页面自己换成新的一版，写过的留着 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { changedTaskSwitcher } from "@/lib/utils/changed-task";
import { draftAnswers } from "@/lib/utils/task-quiz-options";
import { carryTime } from "@/components/quiz/quiz-runner";
import { restoredMessages } from "@/lib/simulation/draft-messages";

const refused = { error: { code: "TASK_VERSION_CHANGED" } };
const shown = { id: "i1", status: "published", contentVersion: 1, handIns: { count: 0 }, title: "旧题" };

describe("要不要换成新的一版", () => {
  afterEach(() => vi.unstubAllGlobals());
  const press = async (refusal: Parameters<ReturnType<typeof changedTaskSwitcher>>[0], answer: unknown) => {
    const get = vi.fn(async () => { if (answer instanceof Error) throw answer; return { json: async () => answer }; });
    vi.stubGlobal("fetch", get);
    const show = vi.fn();
    return { switched: await changedTaskSwitcher(shown, show)(refusal), show, get };
  };
  const fetched = (over: object) => ({ success: true, data: { ...shown, contentVersion: 2, title: "新题", ...over } });

  it("老师改过：读一次、换上；「你已经交过」仍按打开页面时算，另一个页面刚交过也不把这一页换掉", async () => {
    const { switched, show, get } = await press(refused, fetched({ handIns: { count: 1 } }));
    expect(switched).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledExactlyOnceWith({ ...shown, contentVersion: 2, title: "新题" });
  });

  it("别的原因被拒（关闭了、次数用完、读不出原因）：不去读，照常报错", async () => {
    for (const refusal of [{ error: { code: "TASK_NOT_PUBLISHED" } }, { error: { code: "MAX_ATTEMPTS_REACHED" } }, {}, null]) {
      const { switched, show, get } = await press(refusal, fetched({}));
      expect([switched, show.mock.calls.length, get.mock.calls.length]).toEqual([false, 0, 0]);
    }
  });

  it("读到的已经关闭、读不了、断网、版本其实没变：都不换，学生写着的页面留在原处，也不会一直重来", async () => {
    for (const answer of [fetched({ status: "closed" }), { success: false, error: { code: "TASK_INSTANCE_CLOSED" } }, new TypeError("Failed to fetch"), fetched({ contentVersion: 1 })]) {
      const { switched, show } = await press(refused, answer);
      expect([switched, show.mock.calls.length]).toEqual([false, 0]);
    }
  });
});

describe("写过的答案对到新的题上", () => {
  const options = [{ label: "A", content: "国债" }, { label: "B", content: "股票" }];
  const before = [
    { id: "single", type: "single_choice", options }, { id: "multi", type: "multiple_choice", options }, { id: "text", type: "short_answer" },
    { id: "gone", type: "short_answer" }, { id: "toText", type: "single_choice", options }, { id: "toMulti", type: "single_choice", options },
    { id: "toSingle", type: "multiple_choice", options }, { id: "textToSingle", type: "short_answer" }, { id: "lostOption", type: "single_choice", options },
    { id: "textToJudge", type: "short_answer" },
  ];
  const wrote = { single: "B", multi: ["A", "B"], text: "先留应急金", gone: "删掉的题", toText: "A", toMulti: "A", toSingle: ["A", "B"], textToSingle: "国债", lostOption: "B", textToJudge: "我觉得是正确的" };

  it("改错字、调顺序：一个不少", () => {
    expect(draftAnswers(wrote, [...before].reverse(), before)).toEqual(wrote);
  });

  it("删掉的题不带走，新加的题空着；没了的选项、换了题型对不上的当没答", () => {
    const now = [
      { id: "new", type: "short_answer" }, { id: "single", type: "single_choice", options }, { id: "multi", type: "multiple_choice", options: [options[1]] }, { id: "text", type: "short_answer" },
      { id: "toText", type: "short_answer" }, { id: "toMulti", type: "multiple_choice", options }, { id: "toSingle", type: "single_choice", options },
      { id: "textToSingle", type: "single_choice", options }, { id: "lostOption", type: "single_choice", options: [options[0]] },
      { id: "textToJudge", type: "true_false", options: [{ label: "A", content: "正确" }, { label: "B", content: "错误" }] },
    ];
    expect(draftAnswers(wrote, now, before)).toEqual({ single: "B", multi: ["B"], text: "先留应急金", toMulti: ["A"] });
  });
});

describe("限时跟着改", () => {
  it.each([
    ["没改限时：接着走", 90, 10, 10, 90],
    ["加长：补上多出来的", 90, 10, 15, 390],
    ["缩短：最多剩新时限那么多", 1500, 30, 10, 600],
    ["缩短：剩得本来就少的不再扣，不会当场收卷", 90, 30, 10, 90],
    ["本来不限时，改成限时：从头算", null, null, 10, 600],
    ["改成不限时", 90, 10, null, null],
    ["已经到点：不再加时间，接着交", 0, 10, 30, 0],
    ["已经到点、又改成不限时：也接着交", 0, 10, null, 0],
  ])("%s", (_name, left, was, now, expected) => {
    expect(carryTime(left, was, now)).toBe(expected);
  });
});

describe("模拟对话的开场白", () => {
  const opening = { id: "0", role: "ai", text: "旧开场白" };
  it("只打开看过、还没说话：下次打开是老师现在写的那句", () => {
    expect(restoredMessages([opening], "新开场白")).toEqual([{ ...opening, text: "新开场白" }]);
  });
  it("已经聊起来的：第一句不动", () => {
    const talked = [opening, { id: "1", role: "student", text: "您好" }];
    expect(restoredMessages(talked, "新开场白")).toEqual(talked);
  });
});
