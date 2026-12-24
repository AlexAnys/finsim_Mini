/** 老师看学生提问：数量按全部提问数，不跟着「待回复 / 已回复」筛选和一页的上限变 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "./_fixtures/users";
import { buildGetRequest, readJson } from "./_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    course: { findMany: vi.fn() },
    taskInstance: { findUnique: vi.fn() },
    studyBuddyPost: { findMany: vi.fn(), groupBy: vi.fn() },
  },
}));

import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/guards";
import { GET } from "@/app/api/teacher/study-buddy/posts/route";

type Post = { id: string; studentId: string; status: string; courseId: string };
const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
// 150 条：120 条已回复、25 条待回复、5 条没答成；来自 30 个学生
const all: Post[] = Array.from({ length: 150 }, (_, i) => ({
  id: `p${i}`, studentId: `s${i % 30}`, courseId: "c1", status: i < 120 ? "answered" : i < 145 ? "pending" : "error",
}));
const matching = (where: { status?: string }) => all.filter((post) => !where.status || post.status === where.status);

async function get(query: string) {
  const res = await GET(buildGetRequest(`/api/teacher/study-buddy/posts${query}`));
  expect(res.status).toBe(200);
  return (await readJson<{ data: { posts: Post[]; stats: Record<string, number> } }>(res)).data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1));
  mk(prisma.course.findMany).mockResolvedValue([{ id: "c1", courseTitle: "理财" }]);
  mk(prisma.studyBuddyPost.findMany).mockImplementation(async ({ where, take, distinct }: { where: { status?: string }; take?: number; distinct?: string[] }) => {
    const rows = matching(where);
    return distinct ? [...new Map(rows.map((post) => [post.studentId, post])).values()] : rows.slice(0, take);
  });
  mk(prisma.studyBuddyPost.groupBy).mockImplementation(async ({ where }: { where: { status?: string } }) =>
    ["answered", "pending", "error"].map((status) => ({ status, _count: { _all: matching(where).filter((post) => post.status === status).length } })));
});

describe("GET /api/teacher/study-buddy/posts", () => {
  const truth = { total: 150, pending: 25, answered: 120, students: 30 };

  it("超过一页时，总数、已回复、涉及学生仍是全部的数", async () => {
    const data = await get("?scope=all");
    expect(data.posts).toHaveLength(100);
    expect(data.stats).toEqual(truth);
  });

  it("点「待回复」只换列表，几个数不变", async () => {
    const data = await get("?scope=pending");
    expect(data.posts).toHaveLength(25);
    expect(data.stats).toEqual(truth);
  });

  it("数量和列表用同一个范围：自己的课、没隐藏、不是预览", async () => {
    await get("?scope=answered&courseId=c1");
    const list = mk(prisma.studyBuddyPost.findMany).mock.calls[0][0].where;
    const { status, ...scope } = list;
    expect(status).toBe("answered");
    expect(scope).toMatchObject({ hiddenAt: null, isPreview: false });
    expect(mk(prisma.studyBuddyPost.groupBy).mock.calls[0][0].where).toEqual(scope);
    expect(mk(prisma.studyBuddyPost.findMany).mock.calls[1][0].where).toEqual(scope);
  });

  it("别人的课程编号 → 空，不查提问", async () => {
    expect(await get("?courseId=c-other")).toMatchObject({ posts: [], stats: { total: 0 } });
    expect(prisma.studyBuddyPost.findMany).not.toHaveBeenCalled();
  });
});
