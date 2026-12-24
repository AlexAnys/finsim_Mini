import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: { update: vi.fn() } } }));

import { PATCH } from "@/app/api/users/me/route";
import { requireAuth } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";

const save = (body: unknown) =>
  PATCH(new Request("http://localhost/api/users/me", { method: "PATCH", body: JSON.stringify(body) }) as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuth).mockResolvedValue({ session: { user: { id: "u1", role: "student" } }, error: null } as never);
  vi.mocked(prisma.user.update).mockResolvedValue({ id: "u1" } as never);
});

it("没填头像也能保存姓名（设置页留空时发 null）", async () => {
  const res = await save({ name: "小林", avatarUrl: null });
  expect(res.status).toBe(200);
  expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "u1" }, data: { name: "小林", avatarUrl: null },
  }));
});

it("姓名不能为空，也不能借这个接口改角色或班级", async () => {
  expect((await save({ name: "" })).status).toBe(400);
  await save({ name: "小林", role: "admin", classId: "other" });
  expect(vi.mocked(prisma.user.update).mock.calls.at(-1)?.[0].data).toEqual({ name: "小林" });
});
