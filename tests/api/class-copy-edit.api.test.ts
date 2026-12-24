/**
 * 老师在任务页改班级正在用的那一份：打开、保存、再打开，学生和已经批过的那份会怎样。
 * 接口和服务都走真的，只有数据库是一个小的内存假库。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockPrisma } from "../_fixtures/prisma";
import { buildJsonRequest, buildGetRequest, makeRouteContext } from "../_fixtures/requests";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";

vi.mock("@/lib/db/prisma", async () => ({ prisma: (await import("../_fixtures/prisma")).createMockPrisma() }));
vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));

import { requireAuth, requireRole } from "@/lib/auth/guards";
import { prisma as realPrisma } from "@/lib/db/prisma";
import { GET as getInstance } from "@/app/api/lms/task-instances/[id]/route";
import { POST as createInstance } from "@/app/api/lms/task-instances/route";
import { PATCH as saveCopy } from "@/app/api/lms/task-instances/[id]/snapshot/route";
import { GET as getSubmission } from "@/app/api/submissions/[id]/route";
import { GET as getTask } from "@/app/api/tasks/[id]/route";

const prisma = realPrisma as unknown as MockPrisma;
const { teacher1: owner, teacher2: other, studentA1: student } = fixtureUsers;

const options = [{ id: "A", text: "分散风险" }, { id: "B", text: "保证盈利" }];
const paper = () => ({
  id: "task", taskType: "quiz", taskName: "测验", requirements: "旧要求", createdAt: "2026-12-01T00:00:00.000Z",
  quizConfig: { mode: "fixed", timeLimitMinutes: 30, showCorrectAnswer: true, maxQuestions: 6 },
  quizQuestions: [{ id: "q1", type: "single_choice", prompt: "旧题面", options, correctOptionIds: ["A"], correctAnswer: null, explanation: "旧解析", points: 2, difficulty: 3, knowledgeTagIds: ["风险"], order: 0 }],
  scoringCriteria: [], allocationSections: [],
});
type Instance = { id: string; taskSnapshot: ReturnType<typeof paper> | null; [key: string]: unknown };
let instances: Record<string, Instance>;
let collaborators: string[];

const as = (user: Parameters<typeof mockAuthResult>[0]) => {
  const session = mockAuthResult(user) as never;
  vi.mocked(requireRole).mockResolvedValue(session);
  vi.mocked(requireAuth).mockResolvedValue(session);
};
const read = async (res: Response) => ({ status: res.status, body: await res.json() });
const open = async (id: string) => (await read(await getInstance(buildGetRequest(`/api/lms/task-instances/${id}`), makeRouteContext({ id })))).body.data;
/** 任务页显示的内容：有自己那一份用自己的，没有就按建任务时的填好 */
const shown = async (id: string) => { const data = await open(id); return data.taskSnapshot ?? data.task; };
const save = async (id: string, patch: Record<string, unknown>) =>
  read(await saveCopy(buildJsonRequest(`/api/lms/task-instances/${id}/snapshot`, "PATCH", { taskType: "quiz", ...patch }), makeRouteContext({ id })));
const edited = { requirements: "新要求", quizQuestions: [{ id: "q1", type: "single_choice", prompt: "新题面", options, correctOptionIds: ["B"], correctAnswer: null, explanation: null, points: 3, order: 0 }] };

beforeEach(() => {
  vi.clearAllMocks();
  collaborators = [];
  const base = { taskId: "task", taskType: "quiz", status: "published", createdBy: owner.id, courseId: "course", classId: student.classId, groupIds: [], course: { deletedAt: null }, contentVersion: 1, _count: { submissions: 1 } };
  instances = {
    a: { ...base, id: "a", taskSnapshot: paper(), task: paper() },
    b: { ...base, id: "b", taskSnapshot: paper(), task: paper() },
    // 很早发布的班级，没有存过自己那一份
    old: { ...base, id: "old", taskSnapshot: null, task: paper() },
  };
  prisma.taskInstance.findUnique.mockImplementation(async ({ where }) => structuredClone(instances[where.id] ?? null));
  prisma.taskInstance.update.mockImplementation(async ({ where, data }) => Object.assign(instances[where.id], { taskSnapshot: structuredClone(data.taskSnapshot) }));
  prisma.course.findUnique.mockResolvedValue({ createdBy: owner.id });
  prisma.courseTeacher.findUnique.mockImplementation(async ({ where }) => (collaborators.includes(where.courseId_teacherId.teacherId) ? { id: "ct" } : null));
  prisma.submission.findMany.mockResolvedValue([]);
  prisma.submission.count.mockResolvedValue(0);
  as(owner);
});

describe("改完这个班", () => {
  it("再打开还是改后的，学生打开就是新的；另一个班一个字没变", async () => {
    const before = structuredClone(instances.b);
    expect((await save("a", edited)).status).toBe(200);
    expect(await shown("a")).toMatchObject({ requirements: "新要求", taskName: "测验", quizQuestions: [{ id: "q1", prompt: "新题面", correctOptionIds: ["B"], explanation: null, difficulty: 3, knowledgeTagIds: [] }] });
    expect(await shown("a")).toMatchObject({ quizConfig: paper().quizConfig });
    expect(instances.b).toEqual(before);
    as(student);
    expect((await open("a")).task.quizQuestions[0].prompt).toBe("新题面");
    expect((await open("b")).task.quizQuestions[0].prompt).toBe("旧题面");
  });

  it("没存过自己那一份的老班级：打开按建任务时的填好，第一次保存存下完整的一份", async () => {
    expect(await shown("old")).toEqual(paper());
    expect((await save("old", edited)).status).toBe(200);
    const [question] = paper().quizQuestions;
    expect(instances.old.taskSnapshot).toEqual({ ...paper(), requirements: "新要求", quizQuestions: [{ ...question, ...edited.quizQuestions[0], knowledgeTagIds: [] }] });
    expect(instances.old.task).toEqual(paper());
  });

  it("已经批完、公布的那份：分、评语、看到的题，改前改后一个字不差", async () => {
    prisma.submission.findUnique.mockResolvedValue({
      id: "s1", studentId: student.id, taskId: "task", taskInstanceId: "a", taskType: "quiz", status: "graded", deletedAt: null,
      score: 2, maxScore: 2, gradedAt: "2026-12-02T00:00:00.000Z", releasedAt: "2026-12-02T00:00:00.000Z", taskSnapshot: paper(), task: paper(),
      quizSubmission: { answers: [{ questionId: "q1", selectedOptionIds: ["A"] }], evaluation: { totalScore: 2, quizBreakdown: [{ questionId: "q1", score: 2, maxScore: 2, correct: true, comment: "答对了" }] } },
    });
    const result = async () => (await read(await getSubmission(buildGetRequest("/api/submissions/s1"), makeRouteContext({ id: "s1" })))).body;
    as(student);
    const before = await result();
    expect(before.data).toMatchObject({ score: 2, task: { quizQuestions: [{ prompt: "旧题面" }] }, quizSubmission: { evaluation: { quizBreakdown: [{ comment: "答对了" }] } } });
    as(owner);
    expect((await save("a", edited)).status).toBe(200);
    as(student);
    expect(await result()).toEqual(before);
    expect(prisma.submission.update).not.toHaveBeenCalled();
    expect(prisma.submission.updateMany).not.toHaveBeenCalled();
  });

  it("班里有 9 月 9 日以前交的（没存自己那份题）：老师的页面知道不能改，硬存也存不进；没有的班照常", async () => {
    prisma.submission.count.mockImplementation(async ({ where }) => (where.taskInstanceId === "a" && where.taskSnapshot ? 1 : 0));
    expect(await open("a")).toMatchObject({ contentLocked: true });
    expect(await open("b")).toMatchObject({ contentLocked: false });
    expect(await save("a", edited)).toMatchObject({ status: 409, body: { error: { code: "TASK_INSTANCE_HAS_OLD_HAND_INS" } } });
    expect(await shown("a")).toEqual(paper());
    expect(prisma.submission.updateMany).not.toHaveBeenCalled();
    expect((await save("b", edited)).status).toBe(200);
  });
});

describe("谁能改", () => {
  it("同一门课的协作老师能改；课外的老师看不到、改不了，一个字没写", async () => {
    as(other);
    expect((await save("a", edited)).status).toBe(403);
    expect((await getInstance(buildGetRequest("/api/lms/task-instances/a"), makeRouteContext({ id: "a" }))).status).toBe(403);
    expect(prisma.taskInstance.update).not.toHaveBeenCalled();
    collaborators = [other.id];
    expect((await save("a", edited)).status).toBe(200);
    expect(await shown("a")).toMatchObject({ requirements: "新要求" });
  });

  it("任务页上只列这位老师管得到的班级；管理员都看得到", async () => {
    prisma.task.findUnique.mockResolvedValue({ id: "task", creatorId: other.id });
    const classes = () => prisma.task.findUnique.mock.lastCall![0].include.taskInstances.where;
    const openTask = () => getTask(buildGetRequest("/api/tasks/task"), makeRouteContext({ id: "task" }));
    as(other);
    expect((await openTask()).status).toBe(200);
    expect(classes()).toEqual({ OR: [{ createdBy: other.id }, { course: { OR: [{ createdBy: other.id }, { teachers: { some: { teacherId: other.id } } }] } }] });
    as(fixtureUsers.admin);
    expect((await openTask()).status).toBe(200);
    expect(classes()).toBeUndefined();
  });
});

describe("再发给一个班", () => {
  const uuid = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
  const [TASK, COURSE, CLASS, FROM] = [1, 2, 3, 4].map(uuid);
  const send = async (extra: Record<string, unknown> = { fromInstanceId: FROM }) =>
    read(await createInstance(buildJsonRequest("/api/lms/task-instances", "POST", { title: "周测", taskId: TASK, taskType: "quiz", courseId: COURSE, classId: CLASS, dueAt: "2027-01-01T00:00:00Z", ...extra })));
  const written = () => prisma.taskInstance.create.mock.lastCall?.[0].data.taskSnapshot;

  beforeEach(() => {
    instances[FROM] = { ...instances.a, id: FROM, taskId: TASK, taskSnapshot: { ...paper(), requirements: "这个班改过的要求" } };
    prisma.task.findUnique.mockResolvedValue({ id: TASK, creatorId: owner.id });
    prisma.course.findUnique.mockResolvedValue({ id: COURSE, createdBy: owner.id, deletedAt: null, classId: CLASS, classes: [] });
    prisma.taskInstance.create.mockResolvedValue({ id: "new" });
  });

  it("抄的是那个班正在用的一份，不是建任务时的；没说从哪个班抄就照旧", async () => {
    expect((await send()).status).toBe(201);
    expect(written()).toEqual({ ...paper(), requirements: "这个班改过的要求" });
    expect((await send({})).status).toBe(201);
    expect(written()).toBeUndefined();
  });

  it("很早发布、没存过自己那一份的班：抄建任务时的；以前用过的开场白不带过去", async () => {
    instances[FROM].taskSnapshot = null;
    expect((await send()).status).toBe(201);
    expect(written()).toEqual(paper());
    instances[FROM].taskSnapshot = { ...paper(), simulationConfig: { openingLine: "新的", previousOpeningLines: ["旧的"] } } as never;
    expect((await send()).status).toBe(201);
    expect(written()).toEqual({ ...paper(), simulationConfig: { openingLine: "新的" } });
  });

  it("管不到那个班、或那个班不是这个任务的：不收，什么都没建", async () => {
    instances[FROM].taskId = uuid(9);
    expect((await send()).status).toBe(404);
    // 自己建的任务、自己的课，但要抄的是别人课里的班
    instances[FROM].taskId = TASK;
    instances[FROM].createdBy = other.id;
    instances[FROM].courseId = "别人的课";
    prisma.course.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, createdBy: where.id === COURSE ? owner.id : other.id, deletedAt: null, classId: CLASS, classes: [] }));
    expect((await send()).status).toBe(403);
    expect(prisma.taskInstance.create).not.toHaveBeenCalled();
  });
});
