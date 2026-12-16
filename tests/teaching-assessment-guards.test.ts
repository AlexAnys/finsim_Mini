/** 新教学模式的服务端把关：考核任务作答期间不开学习伙伴；和消费卡一起用时账本对不上就不能发布。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: { taskInstance: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() }, studyBuddyPost: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() }, user: { findUnique: vi.fn() } } }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadable: vi.fn(async () => {}), assertTaskReadable: vi.fn(async () => {}) }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn(async () => false), isFeatureEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/services/ai.service", () => ({}));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/course-knowledge-source.service", () => ({ getKnowledgeSourcesForStudyBuddy: vi.fn(async () => []) }));
import { prisma } from "@/lib/db/prisma";
import { isFeaturePaused } from "@/lib/services/feature-flag.service";
import { continueConversation, createPost } from "@/lib/services/study-buddy.service";
import { assertTaskReadyForPublish } from "@/lib/services/task-instance.service";

const snapshot = (mode: string) => ({ simulationConfig: { teachingPlan: { mode, role: "customer", privateFacts: "", ledger: [] } } });
const student = { id: "s1", role: "student", classId: "c1" };
const post = (taskInstanceId: string) => ({ user: student, taskInstanceId, title: "t", question: "q", mode: "socratic" as const, anonymous: false });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isFeaturePaused).mockResolvedValue(false);
});

describe("考核模式下的学习伙伴", () => {
  it("考核任务：学生开不了新提问，也续不了已有提问", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ taskId: "t", courseId: null, taskSnapshot: snapshot("assessment") } as never);
    await expect(createPost(post("i1"))).rejects.toThrow("ASSESSMENT_NO_HINTS");
    vi.mocked(prisma.studyBuddyPost.findUnique).mockResolvedValue({ id: "p", studentId: "s1", taskInstanceId: "i1", messages: [] } as never);
    await expect(continueConversation("p", "s1", "再问一下")).rejects.toThrow("ASSESSMENT_NO_HINTS");
    expect(prisma.studyBuddyPost.update).not.toHaveBeenCalled();
  });

  it("练习任务、没打开的任务、紧急停用时照常", async () => {
    for (const taskSnapshot of [snapshot("practice"), null, { simulationConfig: {} }]) {
      vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ taskId: "t", courseId: null, taskSnapshot } as never);
      await expect(createPost(post("i1"))).rejects.not.toThrow("ASSESSMENT_NO_HINTS");
    }
    vi.mocked(isFeaturePaused).mockResolvedValue(true);
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ taskId: "t", courseId: null, taskSnapshot: snapshot("assessment") } as never);
    await expect(createPost(post("i1"))).rejects.not.toThrow("ASSESSMENT_NO_HINTS");
  });

  it("只带任务编号：本班这个任务有一次是考核就不开，不能借练习那次发布绕开", async () => {
    const byTask = { user: student, taskId: "t", title: "t", question: "q", mode: "socratic" as const, anonymous: false };
    vi.mocked(prisma.taskInstance.findFirst).mockResolvedValue({ courseId: null, taskSnapshot: snapshot("practice") } as never);
    vi.mocked(prisma.taskInstance.findMany).mockResolvedValue([{ taskSnapshot: snapshot("practice") }, { taskSnapshot: snapshot("assessment") }] as never);
    await expect(createPost(byTask)).rejects.toThrow("ASSESSMENT_NO_HINTS");
    vi.mocked(prisma.taskInstance.findMany).mockResolvedValue([{ taskSnapshot: snapshot("practice") }] as never);
    await expect(createPost(byTask)).rejects.not.toThrow("ASSESSMENT_NO_HINTS");
  });

  it("以前只带任务编号开的提问：本班这个任务现在有考核发布，续问也不行", async () => {
    vi.mocked(prisma.studyBuddyPost.findUnique).mockResolvedValue({ id: "p", studentId: "s1", taskId: "t", taskInstanceId: null, messages: [] } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ classId: "c1" } as never);
    vi.mocked(prisma.taskInstance.findMany).mockResolvedValue([{ taskSnapshot: snapshot("practice") }, { taskSnapshot: snapshot("assessment") }] as never);
    await expect(continueConversation("p", "s1", "再问一下")).rejects.toThrow("ASSESSMENT_NO_HINTS");
    expect(prisma.taskInstance.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { taskId: "t", classId: "c1" } }));
    expect(prisma.studyBuddyPost.update).not.toHaveBeenCalled();
    vi.mocked(prisma.taskInstance.findMany).mockResolvedValue([{ taskSnapshot: snapshot("practice") }] as never);
    await continueConversation("p", "s1", "再问一下");
    expect(prisma.studyBuddyPost.update).toHaveBeenCalled();
  });
});

describe("发布前检查", () => {
  const card = { version: 1, template: "spending_optimization", monthlyIncome: 8000, monthlyExpense: 7000, targetSurplus: 1800, items: [] };
  const task = (teachingPlan: unknown) => ({ taskType: "simulation", simulationConfig: { scenario: "s", teachingPlan, studentCard: card }, scoringCriteria: [{ name: "沟通", maxPoints: 10 }] });
  it("AI 访谈学生却配了消费卡、账本凑不出目标：不能发布", () => {
    expect(() => assertTaskReadyForPublish(task({ role: "interviewer" }))).toThrow("INVALID_TEACHING_PLAN");
    expect(() => assertTaskReadyForPublish(task({ ledger: [{ category: "奶茶", original: 600, minimum: 500 }] }))).toThrow("INVALID_TEACHING_PLAN");
  });
  it("打开新教学模式时，评分维度的逐点清单写错（分数加不满）：不能发布；没打开的任务照旧", () => {
    const listed = (teachingPlan: unknown, description: string) => ({ taskType: "simulation", simulationConfig: { scenario: "s", teachingPlan }, scoringCriteria: [{ name: "沟通", maxPoints: 10, description }] });
    expect(() => assertTaskReadyForPublish(listed({}, "4分｜问清支出\n4分｜提出建议"))).toThrow("INVALID_TEACHING_RUBRIC");
    expect(() => assertTaskReadyForPublish(listed({}, "4分｜问清支出\n6分｜提出建议"))).not.toThrow();
    expect(() => assertTaskReadyForPublish(listed({}, "问清支出并提出建议"))).not.toThrow();
    expect(() => assertTaskReadyForPublish(listed(undefined, "4分｜问清支出\n4分｜提出建议"))).not.toThrow();
  });
  it("没打开新教学模式、或账本能凑出方案：照常发布", () => {
    expect(() => assertTaskReadyForPublish(task(undefined))).not.toThrow();
    expect(() => assertTaskReadyForPublish(task({ ledger: [{ category: "奶茶", original: 600, minimum: 0 }, { category: "服饰", original: 1100, minimum: 500 }] }))).not.toThrow();
  });
});
