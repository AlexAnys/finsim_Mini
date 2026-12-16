import { describe, expect, it, vi } from "vitest";
import {
  FEEDBACK_DOORBELL_REPO,
  accountFingerprint,
  doorbellBody,
  ringFeedbackDoorbell,
} from "@/lib/services/feedback-doorbell.service";

// 合成账号：测试里不出现真实老师的登录账号
const TEACHER = "teacher.doorbell@example.edu.cn";
const TEACHERS = [accountFingerprint(TEACHER)];
const NOW = () => new Date("2026-12-16T05:00:00.123Z");

function okFetch() {
  return vi.fn(async () => new Response("{}", { status: 200 }));
}

describe("feedback doorbell", () => {
  it("fingerprint ignores surrounding spaces and letter case, like INBOX_TEACHERS", () => {
    expect(accountFingerprint("  Teacher.Doorbell@Example.edu.cn ")).toBe(accountFingerprint(TEACHER));
    expect(accountFingerprint(TEACHER)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does nothing when the key is not configured", async () => {
    const fetchImpl = okFetch();
    const r = await ringFeedbackDoorbell(TEACHER, { token: "", issue: 7, teachers: TEACHERS, fetchImpl });
    expect(r).toBe("skipped");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does nothing until the doorbell issue is set", async () => {
    const fetchImpl = okFetch();
    const r = await ringFeedbackDoorbell(TEACHER, { token: "t", issue: 0, teachers: TEACHERS, fetchImpl });
    expect(r).toBe("skipped");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not ring for accounts outside the approved list (students, other teachers)", async () => {
    const fetchImpl = okFetch();
    for (const email of ["student1@finsim.edu.cn", "", null, undefined]) {
      const r = await ringFeedbackDoorbell(email, { token: "t", issue: 7, teachers: TEACHERS, fetchImpl });
      expect(r).toBe("skipped");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rings by editing the doorbell issue, with no feedback content or identity in the public body", async () => {
    const fetchImpl = okFetch();
    const r = await ringFeedbackDoorbell(" Teacher.Doorbell@example.edu.cn", {
      token: "secret-token",
      issue: 7,
      teachers: TEACHERS,
      fetchImpl,
      now: NOW,
    });
    expect(r).toBe("rung");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/repos/${FEEDBACK_DOORBELL_REPO}/issues/7`);
    expect(init.method).toBe("PATCH");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body)).toEqual(["body"]);
    expect(body.body).toBe(doorbellBody(NOW()));
    expect(body.body).toContain("2026-12-16T05:00:00.123Z");
    expect(body.body.toLowerCase()).not.toContain("doorbell@");
    expect(body.body).not.toContain(TEACHERS[0]);
  });

  it("reports failure without throwing when GitHub refuses or the network fails", async () => {
    const refused = vi.fn(async () => new Response("no", { status: 401 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await ringFeedbackDoorbell(TEACHER, { token: "secret-token", issue: 7, teachers: TEACHERS, fetchImpl: refused })).toBe("failed");
    const broken = vi.fn(async () => {
      throw new TypeError("fetch failed: secret-token");
    });
    expect(await ringFeedbackDoorbell(TEACHER, { token: "secret-token", issue: 7, teachers: TEACHERS, fetchImpl: broken })).toBe("failed");
    // 日志里不出现钥匙
    for (const call of warn.mock.calls) expect(call.join(" ")).not.toContain("secret-token");
    warn.mockRestore();
  });

  it("gives up after the timeout instead of holding the request", async () => {
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
        }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await ringFeedbackDoorbell(TEACHER, {
      token: "t",
      issue: 7,
      teachers: TEACHERS,
      fetchImpl: hanging as unknown as typeof fetch,
      timeoutMs: 20,
    });
    expect(r).toBe("failed");
    warn.mockRestore();
  });
});
