import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockPrisma } from "./_fixtures/prisma";

vi.mock("@/lib/db/prisma", async () => ({ prisma: (await import("./_fixtures/prisma")).createMockPrisma() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));

import { prisma as realPrisma } from "@/lib/db/prisma";
import { hideStudyBuddyPost } from "@/lib/services/study-buddy.service";

const prisma = realPrisma as unknown as MockPrisma;
const author = { id: "author", role: "teacher" };
const post = (taskInstanceId: string | null) =>
  prisma.studyBuddyPost.findUnique.mockResolvedValue({ id: "p1", studentId: "s1", taskId: "t1", taskInstanceId, hiddenAt: null, task: { creatorId: author.id } });

beforeEach(() => vi.clearAllMocks());

describe("老师删学生提问：发到班里的，看管不管这个班", () => {
  it("自己发的班能删；任务是自己建的、但班是别的老师课里的，不能删", async () => {
    post("i1");
    prisma.taskInstance.findUnique.mockResolvedValue({ id: "i1", createdBy: author.id, courseId: "c1" });
    await hideStudyBuddyPost("p1", author);
    expect(prisma.studyBuddyPost.update).toHaveBeenCalledTimes(1);

    prisma.taskInstance.findUnique.mockResolvedValue({ id: "i1", createdBy: "other", courseId: "c1" });
    prisma.course.findUnique.mockResolvedValue({ id: "c1", createdBy: "other" });
    prisma.courseTeacher.findUnique.mockResolvedValue(null);
    await expect(hideStudyBuddyPost("p1", author)).rejects.toThrow("FORBIDDEN");
    expect(prisma.studyBuddyPost.update).toHaveBeenCalledTimes(1);
  });

  it("任务是别的老师建的，管这个班的协作老师也能删", async () => {
    post("i1");
    prisma.taskInstance.findUnique.mockResolvedValue({ id: "i1", createdBy: "other", courseId: "c1" });
    prisma.course.findUnique.mockResolvedValue({ id: "c1", createdBy: "other" });
    prisma.courseTeacher.findUnique.mockResolvedValue({ id: "ct1" });
    await hideStudyBuddyPost("p1", { id: "helper", role: "teacher" });
    expect(prisma.studyBuddyPost.update).toHaveBeenCalledTimes(1);
  });

  it("没有班级的提问照旧看任务是谁建的", async () => {
    post(null);
    await hideStudyBuddyPost("p1", author);
    expect(prisma.studyBuddyPost.update).toHaveBeenCalledTimes(1);
    await expect(hideStudyBuddyPost("p1", { id: "other", role: "teacher" })).rejects.toThrow("FORBIDDEN");
  });
});
