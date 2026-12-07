import { describe, expect, it, vi } from "vitest";
import { fetchAllMySubmissions, fetchAllSubmissionPages } from "@/lib/utils/my-submissions";

const page = (items: unknown[], totalPages: number) => ({ json: async () => ({ success: true, data: { items, totalPages } }) });

describe("fetchAllMySubmissions", () => {
  it("reads every page instead of stopping at the first 100 (audit lesson: count after all pages)", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(page([{ id: "a" }], 3))
      .mockResolvedValueOnce(page([{ id: "b" }], 3))
      .mockResolvedValueOnce(page([{ id: "c" }], 3));
    const items = await fetchAllMySubmissions(fetchImpl as unknown as typeof fetch);
    expect(items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/api/submissions?pageSize=100&page=1",
      "/api/submissions?pageSize=100&page=2",
      "/api/submissions?pageSize=100&page=3",
    ]);
  });

  it("reports a failed page instead of returning a partial list", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(page([{ id: "a" }], 2))
      .mockResolvedValueOnce({ json: async () => ({ success: false, error: { message: "服务器错误" } }) });
    await expect(fetchAllMySubmissions(fetchImpl as unknown as typeof fetch)).rejects.toThrow("服务器错误");
  });
});

describe("fetchAllSubmissionPages", () => {
  it("keeps the task filter on every page so task analytics use all submissions", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(page([{ id: "a" }], 2))
      .mockResolvedValueOnce(page([{ id: "b" }], 2));
    const items = await fetchAllSubmissionPages<{ id: string }>("taskInstanceId=t1", fetchImpl as unknown as typeof fetch);
    expect(items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/api/submissions?taskInstanceId=t1&pageSize=100&page=1",
      "/api/submissions?taskInstanceId=t1&pageSize=100&page=2",
    ]);
  });
});
