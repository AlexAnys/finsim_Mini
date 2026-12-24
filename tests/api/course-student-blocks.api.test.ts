import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { makeRouteContext } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/course-access", () => ({ assertCourseAccess: vi.fn(), assertCourseReadable: vi.fn() }));
vi.mock("@/lib/services/course.service", () => ({ archiveCourse: vi.fn(), getCourseWithStructure: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { requireAuth } from "@/lib/auth/guards";
import { getCourseWithStructure } from "@/lib/services/course.service";
import { GET } from "@/app/api/lms/courses/[id]/route";

const block = (blockType: string, data: unknown) => ({ id: blockType, blockType, slot: "in", order: 0, data });
const course = { id: "c1", chapters: [{ id: "ch", sections: [{ id: "s", taskInstances: [], contentBlocks: [
  block("markdown", { title: "讲义一", content: "正文", note: "老师备注" }),
  block("resource", { title: "课件", url: "https://example.com/a", description: "说明", note: "老师备注" }),
  block("custom", { title: "自定义", note: "这几个学生要多盯", url: "https://example.com/private", content: "老师自己看的" }),
  block("quiz", null),
] }] }] };

async function open(user: typeof fixtureUsers.studentA1 | typeof fixtureUsers.teacher1) {
  vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(user) as never);
  const res = await GET(new Request("http://localhost/api/lms/courses/c1") as never, makeRouteContext({ id: "c1" }));
  return (await res.json()).data.chapters[0].sections[0].contentBlocks as Array<{ data: Record<string, unknown> | null }>;
}

describe("GET /api/lms/courses/[id]：老师写给自己看的备注不发给学生", () => {
  beforeEach(() => vi.mocked(getCourseWithStructure).mockResolvedValue(course as never));

  it("学生只收到讲义正文、资源说明和链接，其他类型只有标题", async () => {
    const blocks = await open(fixtureUsers.studentA1);
    expect(blocks.map((b) => b.data)).toEqual([
      { title: "讲义一", content: "正文" },
      { title: "课件", url: "https://example.com/a", description: "说明" },
      { title: "自定义" },
      {},
    ]);
    expect(JSON.stringify(blocks)).not.toContain("多盯");
  });

  it("老师看到的不变", async () => {
    expect((await open(fixtureUsers.teacher1)).map((b) => b.data)).toEqual(course.chapters[0].sections[0].contentBlocks.map((b) => b.data));
  });
});
