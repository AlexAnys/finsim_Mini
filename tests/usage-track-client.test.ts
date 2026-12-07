import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { sendUsage, __resetSentUsage } from "@/lib/usage/track-client";

/** 浏览器端上报：同一地址 30 分钟、同一动作 1 分钟内只发一次，失败不抛错。 */

const fetchMock = vi.fn();

beforeEach(() => {
  __resetSentUsage();
  fetchMock.mockReset().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T08:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body as string));

describe("sendUsage", () => {
  it("只发地址或功能名，同一地址 30 分钟内只发一次", () => {
    sendUsage({ path: "/grades" });
    sendUsage({ path: "/grades" });
    sendUsage({ path: "/tasks" });
    expect(bodies()).toEqual([{ path: "/grades" }, { path: "/tasks" }]);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/usage/track");
    vi.setSystemTime(new Date(Date.now() + 30 * 60_000 + 1));
    sendUsage({ path: "/grades" });
    expect(bodies()).toHaveLength(3);
  });

  it("按钮动作 1 分钟内只发一次", () => {
    sendUsage({ feature: "review_release", action: "release" });
    sendUsage({ feature: "review_release", action: "release" });
    vi.setSystemTime(new Date(Date.now() + 60_001));
    sendUsage({ feature: "review_release", action: "release" });
    expect(bodies()).toHaveLength(2);
  });

  it("网络失败不抛错", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(() => sendUsage({ feature: "quiz" })).not.toThrow();
    await vi.runAllTimersAsync();
  });
});
