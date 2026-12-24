import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@/lib/db/prisma", () => ({ prisma: { submission: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() }, taskInstance: { findUnique: vi.fn() } } }));
vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadable: vi.fn(async () => {}) }));
import { GET } from "@/app/api/lms/task-instances/[id]/route";
import { requireRole } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";

// 学生打开作答页时，服务端顺带告诉页面「你交过没有」，页面据此先停在「你已经交过」。
const open = async (role: string) => {
  vi.mocked(requireRole).mockResolvedValue({ error: null, session: { user: { id: "me", role } } } as never);
  const res = await GET(new NextRequest("http://test/api/lms/task-instances/inst"), { params: Promise.resolve({ id: "inst" }) });
  return (await res.json()).data;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ id: "inst", status: "published", task: { id: "task", taskType: "quiz" } } as never);
});

describe("打开任务时带上自己交过几份", () => {
  it("只查自己的、没被老师删掉的，只给份数和最近一份的编号", async () => {
    vi.mocked(prisma.submission.findMany).mockResolvedValue([{ id: "new", requestId: "r2" }, { id: "old", requestId: "r1" }] as never);
    expect((await open("student")).handIns).toEqual({ count: 2, latestSubmissionId: "new", latestRequestId: "r2" });
    expect(prisma.submission.findMany).toHaveBeenCalledWith({
      where: { taskInstanceId: "inst", studentId: "me", deletedAt: null }, orderBy: { submittedAt: "desc" }, select: { id: true, requestId: true },
    });
  });
  it("任务关了以后回看：给他交的那一份，老师后来改过的不算；还开着的给班级现在的", async () => {
    const paper = (prompt: string) => ({ taskName: "测验", taskType: "quiz", quizQuestions: [{ id: "q1", prompt }] });
    vi.mocked(prisma.submission.findMany).mockResolvedValue([{ id: "new", requestId: "r2" }] as never);
    vi.mocked(prisma.submission.findUnique).mockResolvedValue({ id: "new", taskSnapshot: paper("他交的"), task: paper("建任务时的") } as never);
    for (const [status, prompt] of [["closed", "他交的"], ["published", "老师改过的"]]) {
      vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ id: "inst", status, taskSnapshot: paper("老师改过的"), task: paper("建任务时的") } as never);
      const seen = await open("student");
      expect([seen.taskSnapshot, seen.task].map((task) => task.quizQuestions[0].prompt)).toEqual([prompt, prompt]);
    }
  });
  it("没交过是 0 份；老师打开不带这一项", async () => {
    vi.mocked(prisma.submission.findMany).mockResolvedValue([]);
    expect((await open("student")).handIns).toEqual({ count: 0, latestSubmissionId: null, latestRequestId: null });
    expect((await open("teacher")).handIns).toBeUndefined();
  });
});
