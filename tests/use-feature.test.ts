import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetFeatureCache, subscribeFeatures } from "@/lib/hooks/use-feature";

function respond(enabled: string[], paused: string[] = []) {
  return Promise.resolve({ json: () => Promise.resolve({ success: true, data: { enabled, paused } }) });
}

describe("subscribeFeatures：页面开着时开关变化 1 分钟内生效", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    __resetFeatureCache();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    __resetFeatureCache();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("每 60 秒重新取一次并通知订阅者", async () => {
    fetchMock.mockImplementationOnce(() => respond(["student_card"]));
    fetchMock.mockImplementationOnce(() => respond([]));
    const seen: boolean[] = [];
    const stop = subscribeFeatures((s) => seen.push(s.enabled.has("student_card")));

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([true]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([true, false]);
    stop();
  });

  it("同时带回紧急停用的功能", async () => {
    fetchMock.mockImplementationOnce(() => respond([], ["student_card"]));
    const seen: boolean[] = [];
    const stop = subscribeFeatures((s) => seen.push(s.paused.has("student_card")));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual([true]);
    stop();
  });

  it("最后一个订阅者离开后停止轮询", async () => {
    fetchMock.mockImplementation(() => respond([]));
    const stopA = subscribeFeatures(() => undefined);
    const stopB = subscribeFeatures(() => undefined);
    stopA();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    stopB();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("请求失败时保留上一次的结果，不当成全部关闭", async () => {
    fetchMock.mockImplementationOnce(() => respond(["student_card"]));
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    const seen: boolean[] = [];
    const stop = subscribeFeatures((s) => seen.push(s.enabled.has("student_card")));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([true]);
    stop();
  });
});
