import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn(), requireAuth: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    announcement: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn(async ({ data }) => data), findMany: vi.fn(async () => []) },
    course: { findUnique: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
  },
}));

import { DELETE } from "@/app/api/lms/announcements/[id]/route";
import { GET, POST } from "@/app/api/lms/announcements/route";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";
import { logAuditEvent } from "@/lib/services/audit.service";

const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const as = (id: string, role = "teacher") => fn(requireRole).mockResolvedValue({ session: { user: { id, role } }, error: null });
const remove = () => DELETE({} as never, { params: Promise.resolve({ id: "ann" }) });

beforeEach(() => {
  vi.clearAllMocks();
  fn(prisma.announcement.findFirst).mockResolvedValue({ courseId: "course", title: "停课通知" });
  fn(prisma.announcement.updateMany).mockResolvedValue({ count: 1 });
  fn(prisma.course.findUnique).mockResolvedValue({ id: "course", createdBy: "owner", deletedAt: null });
  fn(prisma.courseTeacher.findUnique).mockResolvedValue(null);
});

describe("删除公告", () => {
  it("课程负责人能删，内容收起来不真删，并留下是哪一条的操作记录", async () => {
    as("owner");
    expect((await remove()).status).toBe(200);
    expect(prisma.announcement.updateMany).toHaveBeenCalledWith({ where: { id: "ann", status: { not: "archived" } }, data: { status: "archived" } });
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "announcement.delete", actorId: "owner", actorRole: "owner", metadata: { courseId: "course", title: "停课通知" },
    }));
  });

  it("协作老师和管理员也能删", async () => {
    as("helper");
    fn(prisma.courseTeacher.findUnique).mockResolvedValue({ id: "link" });
    expect((await remove()).status).toBe(200);
    fn(prisma.courseTeacher.findUnique).mockResolvedValue(null);
    as("boss", "admin");
    expect((await remove()).status).toBe(200);
  });

  it("已归档的课程不能再动公告", async () => {
    as("owner");
    fn(prisma.course.findUnique).mockResolvedValue({ id: "course", createdBy: "owner", deletedAt: new Date() });
    expect((await remove()).ok).toBe(false);
    expect(prisma.announcement.updateMany).not.toHaveBeenCalled();
  });

  it("两个人同时删，后一个也说「公告不存在」", async () => {
    as("owner");
    fn(prisma.announcement.updateMany).mockResolvedValue({ count: 0 });
    expect((await remove()).status).toBe(404);
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("别的老师删不了", async () => {
    as("outsider");
    expect((await remove()).status).toBe(403);
    expect(prisma.announcement.updateMany).not.toHaveBeenCalled();
  });

  it("已经被删掉的公告说得清楚，不报服务器错误", async () => {
    as("owner");
    fn(prisma.announcement.findFirst).mockResolvedValue(null);
    const res = await remove();
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toContain("公告不存在");
  });

  it("学生和没登录的人进不来", async () => {
    const refused = new Response(null, { status: 403 });
    fn(requireRole).mockResolvedValue({ session: null, error: refused });
    expect(await remove()).toBe(refused);
    expect(requireRole).toHaveBeenCalledWith(["teacher", "admin"]);
  });
});

describe("发公告", () => {
  const courseId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const post = (body: object) => POST(new NextRequest("http://test/api/lms/announcements", { method: "POST", body: JSON.stringify(body) }));

  it("老师发出去就是已发布；管理员也能给任何课程发", async () => {
    for (const [id, role] of [["owner", "teacher"], ["boss", "admin"]]) {
      as(id, role);
      expect((await post({ courseId, title: "停课通知", body: "周五停课", status: "published" })).status).toBe(201);
      expect(prisma.announcement.create).toHaveBeenLastCalledWith({ data: { courseId, title: "停课通知", body: "周五停课", status: "published", createdBy: id } });
    }
    as("outsider");
    expect((await post({ courseId, title: "停课通知", body: "周五停课" })).status).toBe(403);
  });

  // eslint-disable-next-line finsim/test-runs-product-code -- 以前就坏在页面和接口的字段名对不上，这页没有浏览器测试会点「发布」
  it("页面交上来的字段和接口要的一致（以前交的是 content，接口要 body，怎么发都失败）", () => {
    const page = readFileSync("app/teacher/announcements/page.tsx", "utf8");
    expect(page).toContain("body: newContent.trim()");
    expect(page).toContain('status: "published"');
    expect(page).not.toMatch(/content: newContent/);
  });

  it("老师的列表里没有删掉的", async () => {
    fn(requireAuth).mockResolvedValue({ session: { user: { id: "owner", role: "teacher" } }, error: null });
    await GET(new NextRequest("http://test/api/lms/announcements"));
    expect(fn(prisma.announcement.findMany).mock.calls[0][0].where.status).toEqual({ not: "archived" });
  });
});
