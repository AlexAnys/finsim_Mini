/**
 * 学生按任务模板编号访问时，也要守住两条已有的规矩：
 * 1. 只发给部分小组的任务，不在组里的学生看不到（负责人 2026-12-16，PR #68）——以前只查「本班有没有已发布的」；
 * 2. 学生拿到的是发布时冻结的那一版，老师之后改了模板、还没同步的内容不带出去。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthError, mockAuthResult } from "./_fixtures/users";
import { buildGetRequest, makeRouteContext, readJson } from "./_fixtures/requests";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    task: { findUnique: vi.fn() },
    taskInstance: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    submission: { count: vi.fn(async () => 0), findFirst: vi.fn(), findMany: vi.fn(async () => []) },
    studentGroupMember: { findFirst: vi.fn() },
    studyBuddyPost: { create: vi.fn(), findUnique: vi.fn(async () => null), update: vi.fn() },
    course: { findUnique: vi.fn(), findFirst: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn(async () => false), isFeatureEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/services/ai.service", () => ({ aiGenerateText: vi.fn(async () => "") }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn() }));
vi.mock("@/lib/services/notification.service", () => ({ notifyTaskPublished: vi.fn() }));
vi.mock("@/lib/services/course-knowledge-source.service", () => ({ getKnowledgeSourcesForStudyBuddy: vi.fn(async () => []) }));

import { prisma } from "@/lib/db/prisma";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertTaskReadable } from "@/lib/auth/resource-access";
import { createPost } from "@/lib/services/study-buddy.service";
import { GET as taskGET } from "@/app/api/tasks/[id]/route";
import { GET as instanceGET } from "@/app/api/lms/task-instances/[id]/route";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const student = fixtureUsers.studentA1;
const user = { id: student.id, role: student.role, classId: student.classId };
const TASK = "task-1";

/** 本班这个模板的已发布实例；按 where 里的条件在假数据里筛，方便核对查询条件有没有带上班级和状态 */
type Inst = { id: string; groupIds: string[] | null; courseId?: string | null; classId?: string; status?: string; taskSnapshot?: unknown };
function instances(list: Inst[]) {
  const rows = list.map((inst) => ({ classId: student.classId, status: "published", courseId: null, taskSnapshot: null, ...inst }));
  mk(prisma.taskInstance.findMany).mockImplementation(async ({ where }: { where: { classId?: string; status?: string } }) =>
    rows.filter((row) => (!where.classId || row.classId === where.classId) && (!where.status || row.status === where.status)));
  mk(prisma.taskInstance.findFirst).mockImplementation(async ({ where }: { where: { classId?: string; status?: string } }) =>
    rows.find((row) => (!where.classId || row.classId === where.classId) && (!where.status || row.status === where.status)) ?? null);
  mk(prisma.taskInstance.findUnique).mockImplementation(async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null);
}
const inGroups = (...groupIds: string[]) =>
  mk(prisma.studentGroupMember.findFirst).mockImplementation(async ({ where }: { where: { groupId: { in: string[] } } }) => {
    const hit = where.groupId.in.find((id) => groupIds.includes(id));
    return hit ? { groupId: hit } : null;
  });
const handedIn = (...instanceIds: string[]) =>
  mk(prisma.submission.findFirst).mockImplementation(async ({ where }: { where: { taskInstanceId: string | { in: string[] } } }) => {
    const asked = typeof where.taskInstanceId === "string" ? [where.taskInstanceId] : where.taskInstanceId.in;
    const hit = asked.find((id) => instanceIds.includes(id));
    return hit ? { id: "sub-1", taskInstanceId: hit } : null;
  });

beforeEach(() => {
  vi.clearAllMocks();
  mk(prisma.task.findUnique).mockResolvedValue({ id: TASK, creatorId: "t1" });
  mk(prisma.studyBuddyPost.create).mockResolvedValue({ id: "p1" });
  inGroups();
  handedIn();
});

describe("assertTaskReadable：学生要有一个自己真的能看的本班已发布实例", () => {
  it("任务只发给别的小组、自己也没交过 → FORBIDDEN", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"] }]);
    await expect(assertTaskReadable(TASK, user)).rejects.toThrow("FORBIDDEN");
  });

  it("没限定小组的实例照常能看（groupIds 为空数组或老数据的 NULL）", async () => {
    instances([{ id: "i-all", groupIds: [] }]);
    await expect(assertTaskReadable(TASK, user)).resolves.toBeUndefined();
    instances([{ id: "i-old", groupIds: null }]);
    await expect(assertTaskReadable(TASK, user)).resolves.toBeUndefined();
  });

  it("自己在组里 → 能看", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"] }, { id: "i-mine", groupIds: ["g-mine"] }]);
    inGroups("g-mine");
    await expect(assertTaskReadable(TASK, user)).resolves.toBeUndefined();
  });

  it("换组前交过的 → 仍能看（和按实例访问的规则一致）", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"] }]);
    handedIn("i-other");
    await expect(assertTaskReadable(TASK, user)).resolves.toBeUndefined();
  });

  it("以前交的那份已经删掉 → 不算交过，不放行", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"] }]);
    mk(prisma.submission.findFirst).mockImplementation(async ({ where }: { where: { deletedAt?: null } }) =>
      (where.deletedAt === null ? null : { id: "sub-deleted", taskInstanceId: "i-other" }));
    await expect(assertTaskReadable(TASK, user)).rejects.toThrow("FORBIDDEN");
  });

  it("学生还没进班 → FORBIDDEN，不会因为没有班级条件就放行别班的任务", async () => {
    instances([{ id: "i-all", groupIds: [] }]);
    for (const classId of [undefined, null]) {
      await expect(assertTaskReadable(TASK, { ...user, classId })).rejects.toThrow("FORBIDDEN");
    }
  });

  it("本班没有已发布的实例（只有草稿 / 已关闭 / 别班的）→ FORBIDDEN，和以前一样", async () => {
    instances([{ id: "i-draft", groupIds: [], status: "draft" }, { id: "i-closed", groupIds: [], status: "closed" }, { id: "i-b", groupIds: [], classId: "class-B" }]);
    handedIn("i-closed");
    await expect(assertTaskReadable(TASK, user)).rejects.toThrow("FORBIDDEN");
    expect(prisma.taskInstance.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ taskId: TASK, classId: student.classId, status: "published", OR: [{ courseId: null }, { course: { deletedAt: null } }] }),
    }));
  });

  it("老师和管理员不受影响", async () => {
    await expect(assertTaskReadable(TASK, { id: "t1", role: "teacher" })).resolves.toBeUndefined();
    await expect(assertTaskReadable(TASK, { id: "a1", role: "admin" })).resolves.toBeUndefined();
    expect(prisma.studentGroupMember.findFirst).not.toHaveBeenCalled();
  });
});

describe("学习伙伴：只带任务编号提问", () => {
  const ask = { user, taskId: TASK, title: "t", question: "q", mode: "socratic" as const, anonymous: false };

  it("别组的任务 → FORBIDDEN，不建提问", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"], courseId: "course-other" }]);
    await expect(createPost(ask)).rejects.toThrow("FORBIDDEN");
    expect(prisma.studyBuddyPost.create).not.toHaveBeenCalled();
  });

  it("课程取自学生真的能看的那个实例，不是本班随便一个", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"], courseId: "course-other" }, { id: "i-mine", groupIds: ["g-mine"], courseId: "course-mine" }]);
    inGroups("g-mine");
    await createPost(ask);
    expect(mk(prisma.studyBuddyPost.create).mock.calls[0][0].data).toMatchObject({ taskId: TASK, courseId: "course-mine" });
  });
});

describe("GET /api/tasks/:id（学生）", () => {
  const live = { id: TASK, taskName: "改后的名字", taskType: "quiz", quizQuestions: [{ id: "q-new", prompt: "还没发布的新题", correctAnswer: "x" }], taskInstances: [{ id: "i-b" }], _count: { taskInstances: 3 }, creator: { email: "t@example.com" } };
  const frozen = { id: TASK, taskName: "发布时的名字", taskType: "quiz", quizQuestions: [{ id: "q-old", prompt: "发布时的题", correctAnswer: "y" }] };
  const get = () => taskGET(buildGetRequest(`/api/tasks/${TASK}`), makeRouteContext({ id: TASK }));

  beforeEach(() => {
    mk(requireAuth).mockResolvedValue(mockAuthResult(student));
    mk(prisma.task.findUnique).mockImplementation(async ({ include }: { include?: unknown }) => (include ? live : { id: TASK, creatorId: "t1" }));
  });

  it("401：未登录", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await get()).status).toBe(401);
  });

  it("403：任务只发给别的小组", async () => {
    instances([{ id: "i-other", groupIds: ["g-other"], taskSnapshot: frozen }]);
    expect((await get()).status).toBe(403);
  });

  it("200：返回发布时冻结的那一版，不带老师改后还没同步的内容，也不带答案", async () => {
    instances([{ id: "i-all", groupIds: [], taskSnapshot: frozen }]);
    const res = await get();
    expect(res.status).toBe(200);
    const body = await readJson<{ data: { taskName: string; quizQuestions: Array<Record<string, unknown>> } }>(res);
    expect(body.data.taskName).toBe("发布时的名字");
    expect(body.data.quizQuestions).toEqual([{ id: "q-old", prompt: "发布时的题" }]);
    expect(JSON.stringify(body)).not.toContain("还没发布的新题");
  });

  it("200：旧实例没有快照的照旧返回现行模板（仍去掉答案）", async () => {
    instances([{ id: "i-all", groupIds: [], taskSnapshot: null }]);
    const body = await readJson<{ data: { taskName: string; quizQuestions: Array<Record<string, unknown>> } }>(await get());
    expect(body.data.taskName).toBe("改后的名字");
    expect(body.data.quizQuestions[0]).not.toHaveProperty("correctAnswer");
    // 别班的发布情况、老师的邮箱不给学生
    expect(body.data).not.toHaveProperty("taskInstances");
    expect(body.data).not.toHaveProperty("_count");
    expect(JSON.stringify(body)).not.toContain("t@example.com");
  });

  it("老师看到的不变：现行模板、带答案", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthResult({ ...fixtureUsers.teacher1, id: "t1" }));
    instances([{ id: "i-all", groupIds: [], taskSnapshot: frozen }]);
    const body = await readJson<{ data: unknown }>(await get());
    expect(body.data).toEqual(live);
  });
});

describe("GET /api/lms/task-instances/:id（学生）", () => {
  const liveTask = { id: TASK, taskName: "改后的名字", taskType: "quiz", quizQuestions: [{ id: "q-new", prompt: "还没发布的新题", correctAnswer: "x" }] };
  const frozen = { id: TASK, taskName: "发布时的名字", taskType: "quiz", quizQuestions: [{ id: "q-old", prompt: "发布时的题", correctAnswer: "y" }] };
  const row = (taskSnapshot: unknown) => ({ id: "i-1", title: "实例", classId: student.classId, courseId: null, createdBy: "t1", status: "published", groupIds: [], course: null, taskSnapshot, task: liveTask });
  const get = () => instanceGET(buildGetRequest("/api/lms/task-instances/i-1"), makeRouteContext({ id: "i-1" }));
  type Body = { data: { task: { taskName: string; taskType: string; quizQuestions: unknown[] }; taskSnapshot: { taskName: string } | null } };

  it("学生：task 字段是发布时冻结的那一版，页面读 task.taskType 不受影响", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(student));
    mk(prisma.taskInstance.findUnique).mockResolvedValue(row(frozen));
    const res = await get();
    expect(res.status).toBe(200);
    const body = await readJson<Body>(res);
    expect(body.data.task).toEqual({ id: TASK, taskName: "发布时的名字", taskType: "quiz", quizQuestions: [{ id: "q-old", prompt: "发布时的题" }] });
    expect(body.data.taskSnapshot?.taskName).toBe("发布时的名字");
    expect(JSON.stringify(body)).not.toContain("还没发布的新题");
  });

  it("学生：旧实例没有快照的照旧用现行模板", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(student));
    mk(prisma.taskInstance.findUnique).mockResolvedValue(row(null));
    const body = await readJson<Body>(await get());
    expect(body.data.task.taskName).toBe("改后的名字");
  });

  it("老师看到的不变：现行模板和快照都在", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult({ ...fixtureUsers.teacher1, id: "t1" }));
    mk(prisma.taskInstance.findUnique).mockResolvedValue(row(frozen));
    const body = await readJson<{ data: unknown }>(await get());
    expect(body.data).toEqual({ ...row(frozen), contentLocked: false });
  });

  it("401 / 403 照旧", async () => {
    mk(requireRole).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await get()).status).toBe(401);
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.studentB1));
    mk(prisma.taskInstance.findUnique).mockResolvedValue(row(frozen));
    expect((await get()).status).toBe(403);
  });
});
