import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetAcceptedSubmission, submissionRefusal } from "@/lib/utils/submission-request";

describe("上一次其实交成功了、回执没收到", () => {
  afterEach(() => vi.unstubAllGlobals());
  const browser = (requestId: string) => {
    const store = new Map([
      ["finsim_submission_request_me_inst", requestId], ["finsim_quiz_draft_me_live_inst", "旧答案"], ["finsim_subj_draft_me_live_inst", "旧答案"],
      ["finsim_quiz_attempt_me_inst", "attempt"], ["finsim_quiz_draft_me_live_other", "别的任务"],
    ]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => store.delete(k) });
    return store;
  };
  it("本机留着的就是服务器收下的那次：编号、草稿都清掉，「再做一次」从头开始", () => {
    const store = browser("r2");
    forgetAcceptedSubmission("me", "inst", "r2");
    expect([...store.keys()]).toEqual(["finsim_quiz_draft_me_live_other"]);
  });
  it("本机是还没交的新一次，或服务器没告诉编号：一样都不动", () => {
    const store = browser("r3");
    forgetAcceptedSubmission("me", "inst", "r2");
    forgetAcceptedSubmission("me", "inst", null);
    expect(store.size).toBe(5);
  });
});

describe("交卷被拒时要不要忘掉提交编号", () => {
  it("那份已被老师删掉：忘掉旧编号，刷新后能重新交", () => {
    const forget = vi.fn();
    expect(submissionRefusal({ error: { code: "SUBMISSION_REQUEST_CONFLICT", message: "上次交的那份已被老师删除" } }, forget).message).toContain("已被老师删除");
    expect(forget).toHaveBeenCalledOnce();
  });
  it("其他失败保留编号：再交只会取回原来那份，不会多算一次", () => {
    const forget = vi.fn();
    expect(submissionRefusal({ error: { code: "MAX_ATTEMPTS_REACHED", message: "次数已用完" } }, forget).message).toBe("次数已用完");
    expect(submissionRefusal(null, forget).message).toBe("提交失败");
    expect(forget).not.toHaveBeenCalled();
  });
});
