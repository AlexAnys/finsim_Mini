import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { errorText } from "@/lib/utils/error-text";

describe("出错时给人看的话", () => {
  it.each(["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "The network connection was lost.", "The Internet connection appears to be offline."])("断网时浏览器的英文「%s」换成中文", (message) => {
    expect(errorText(new TypeError(message), "加载失败")).toBe("网络没连上，请检查后再试");
  });
  it("自己写的说明原样给，没有说明用备用的", () => {
    expect(errorText(new Error("任务已截止"), "提交失败")).toBe("任务已截止");
    expect(errorText(new Error(""), "提交失败")).toBe("提交失败");
    expect(errorText("x", "提交失败")).toBe("提交失败");
  });
  it("服务器回了一张网页而不是数据时，也不冒英文", async () => {
    const err = await new Response("<html><h1>502 Bad Gateway</h1></html>").json().catch((e: unknown) => e);
    expect(errorText(err, "加载失败")).toBe("加载失败");
    expect(errorText(Object.assign(new Error("The string did not match the expected pattern."), { name: "SyntaxError" }), "加载失败")).toBe("加载失败");
  });

  // 直接把 err.message 显示出来，断网时就会冒出英文；新写的页面都要过 errorText
  // eslint-disable-next-line finsim/test-runs-product-code -- 扫全部页面，守住以后新写的
  it("页面里不再直接显示 err.message", () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : name.endsWith(".tsx") ? [path] : [];
    });
    const direct = [...files("app"), ...files("components")].filter((file) => /instanceof Error\s*\?\s*\w+\.message\s*:\s*"/.test(readFileSync(file, "utf8")));
    expect(direct).toEqual([]);
  });
});
