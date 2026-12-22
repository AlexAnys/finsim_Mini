import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportFailure, watchScriptErrors } from "@/lib/usage/report-failure";

/** 浏览器这一头：崩掉或点了没反应时上报，只发地址和错误类型。 */
const ORIGIN = "https://finsim.example";
const OURS = `${ORIGIN}/_next/static/chunks/app.js`;
let listeners: Record<string, (event: unknown) => void>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  listeners = {};
  fetchMock = vi.fn(async () => new Response());
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", {
    location: { origin: ORIGIN, pathname: "/sim/clx123" },
    addEventListener: (name: string, fn: (event: unknown) => void) => { listeners[name] = fn; },
    removeEventListener: (name: string) => { delete listeners[name]; },
  });
});
afterEach(() => vi.unstubAllGlobals());

const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));

describe("上报页面出错", () => {
  it("只发地址、类别和错误类型，不发报错原文", () => {
    reportFailure("page", new TypeError("Cannot read '张三的作答'"));
    reportFailure("page", Object.assign(new Error("x"), { name: "ZhangSanError" }));
    expect(sent()).toEqual([{ path: "/sim/clx123", kind: "page", code: "TypeError" }, { path: "/sim/clx123", kind: "page", code: "Error" }]);
  });

  it("更新网站后的旧文件、断网、主动取消，不是功能坏了", () => {
    for (const error of [
      Object.assign(new Error("Loading chunk 12 failed"), { name: "ChunkLoadError" }), new TypeError("Failed to fetch"), new TypeError("Load failed"),
      Object.assign(new Error("x"), { name: "AbortError" }), new Error("ResizeObserver loop completed"), "not an error",
    ]) reportFailure("script", error);
    expect(sent()).toEqual([]);
  });

  it("上报失败也不会再给用户添一个错误", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(() => reportFailure("page", new TypeError("x"))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("点了没反应：只认我们自己的程序，浏览器插件的不算；离开页面后不再听", () => {
    const stop = watchScriptErrors();
    const withStack = (source: string) => Object.assign(new TypeError("x"), { stack: `TypeError: x\n at f (${source}:1:1)` });
    listeners.error({ filename: OURS, error: new TypeError("x") });
    listeners.error({ filename: "chrome-extension://abc/inject.js", error: new TypeError("x") });
    listeners.unhandledrejection({ reason: withStack(OURS) });
    listeners.unhandledrejection({ reason: withStack("chrome-extension://abc/inject.js") });
    listeners.unhandledrejection({ reason: "text" });
    expect(sent()).toHaveLength(2);
    stop();
    expect(listeners).toEqual({});
  });
});
