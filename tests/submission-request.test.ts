import { describe, expect, it, vi } from "vitest";
import { submissionRefusal } from "@/lib/utils/submission-request";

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
