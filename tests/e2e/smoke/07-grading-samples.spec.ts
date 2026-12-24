import { test } from "@playwright/test";
import { apiLoginAs } from "./_setup";

/** 只作测量、不合并：充值后，两个模型各同时发 40 个很短的请求，看还有没有「同时请求数超过上限」。 */
test("只作测量：同时请求的上限恢复了没有", async ({ baseURL }) => {
  test.setTimeout(5 * 60_000);
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  for (const model of ["deepseek-flash", "deepseek-v4-pro"]) {
    const rows = await Promise.all(Array.from({ length: 40 }, async () => {
      const startedAt = Date.now();
      const response = await teacher.post("/api/ai/tool-settings/test-connection", { data: { provider: "deepseek", model } });
      const body = await response.json().catch(() => ({}));
      return { ok: response.ok() && body.success === true, ms: Date.now() - startedAt, why: `${response.status()} ${body.error?.code ?? ""} ${String(body.error?.message ?? "").slice(0, 80)}` };
    }));
    const failed = rows.filter((row) => !row.ok);
    const ms = rows.map((row) => row.ms).sort((a, b) => a - b);
    console.log(`恢复检查 ${model}：40 个同时发，成功 ${rows.length - failed.length}，失败 ${failed.length}；耗时中位 ${ms[20]} 毫秒，最长 ${ms[39]} 毫秒${failed.length ? `；失败原因 ${[...new Set(failed.map((row) => row.why))].join(" / ")}` : ""}`);
  }
  await teacher.dispose();
});
