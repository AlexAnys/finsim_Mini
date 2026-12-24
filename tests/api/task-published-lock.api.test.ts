/**
 * 任务发布过（有不是草稿的班级，关闭了的也算），建任务时的那一份就不能再改、不能再导题；只有草稿的、没有班级的照旧。
 * PATCH /api/tasks/[id] 和 POST /api/import-jobs 都走真的服务，只有数据库、存文件和 AI 是假的。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { MockPrisma } from "../_fixtures/prisma";
import { buildJsonRequest, makeRouteContext } from "../_fixtures/requests";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";

const { save, aiGenerateJSON } = vi.hoisted(() => ({ save: vi.fn(), aiGenerateJSON: vi.fn() }));

vi.mock("@/lib/db/prisma", async () => ({ prisma: (await import("../_fixtures/prisma")).createMockPrisma() }));
vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/ai.service", () => ({ aiGenerateJSON }));
vi.mock("@/lib/services/document-ingestion.service", () => ({ extractDocumentText: async () => ({ status: "ready", text: "1. 单选题" }) }));
vi.mock("fs/promises", async (original) => ({ ...(await original<typeof import("fs/promises")>()), readFile: async () => Buffer.from("x") }));
vi.mock("@/lib/services/storage.service", async (original) => ({
  ...(await original<typeof import("@/lib/services/storage.service")>()),
  getStorage: () => ({ save }),
}));

import { requireRole } from "@/lib/auth/guards";
import { prisma as realPrisma } from "@/lib/db/prisma";
import { PATCH } from "@/app/api/tasks/[id]/route";
import { POST } from "@/app/api/import-jobs/route";

const prisma = realPrisma as unknown as MockPrisma;
const taskId = "00000000-0000-4000-8000-00000000f001";
const teacher = fixtureUsers.teacher1;
let statuses: string[];

const patch = () => PATCH(
  buildJsonRequest(`/api/tasks/${taskId}`, "PATCH", {
    taskName: "改名", quizConfig: { mode: "fixed", timeLimitMinutes: 5 },
    quizQuestions: [{ type: "short_answer", prompt: "新题", points: 1, order: 0 }],
  }),
  makeRouteContext({ id: taskId }),
);
function importFile() {
  const body = new FormData();
  body.set("file", new File(["1. 单选题"], "题库.pdf", { type: "application/pdf" }));
  body.set("taskId", taskId);
  return POST(new NextRequest("http://localhost:3000/api/import-jobs", { method: "POST", body }));
}
/** 对任务和题目的写入，一次都不能有 */
const contentWrites = () => [prisma.task, prisma.quizConfig, prisma.quizQuestion, prisma.scoringCriterion, prisma.allocationSection]
  .flatMap((model) => [model.create, model.createMany, model.update, model.updateMany, model.upsert, model.delete, model.deleteMany])
  .flatMap((write) => write.mock.calls);
const finishedJob = () => vi.waitFor(() => {
  const data = prisma.importJob.update.mock.lastCall![0].data;
  expect(["completed", "failed"]).toContain(data.status);
  return data;
});

beforeEach(() => {
  vi.clearAllMocks();
  statuses = [];
  vi.mocked(requireRole).mockResolvedValue(mockAuthResult(teacher) as never);
  prisma.task.findUnique.mockResolvedValue({ id: taskId, creatorId: teacher.id, taskName: "测验", taskType: "quiz", requirements: null });
  prisma.task.update.mockResolvedValue({ id: taskId });
  prisma.taskInstance.count.mockImplementation(async ({ where }) => statuses.filter((s) => where.taskId === taskId && s !== where.status.not).length);
  prisma.quizQuestion.findMany.mockResolvedValue([]);
  prisma.quizQuestion.count.mockResolvedValue(2);
  prisma.importJob.create.mockResolvedValue({ id: "job" });
  prisma.importJob.findUnique.mockResolvedValue({ id: "job", taskId, filePath: "bank.pdf", fileName: "题库.pdf" });
  save.mockResolvedValue({ filePath: "bank.pdf" });
  aiGenerateJSON.mockResolvedValue({ questions: [{ type: "short_answer", prompt: "导入的题", points: 1 }] });
});

describe.each([[["published"]], [["closed"]], [["archived"]], [["draft", "published"]]])("发布过（%j）", (list) => {
  it.each([["改", patch], ["导题", importFile]])("%s被拒，题目和设置一个字没变", async (_name, send) => {
    statuses = list;
    const res = await send();
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({ code: "TASK_ALREADY_PUBLISHED", message: expect.stringContaining("刷新页面再改") });
    expect(contentWrites()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    expect(prisma.importJob.create).not.toHaveBeenCalled();
  });
});

describe.each([[[]], [["draft"]]])("没发布过（%j）", (list) => {
  it("照旧能改、能导", async () => {
    statuses = list;
    expect((await patch()).status).toBe(200);
    expect(prisma.quizQuestion.createMany.mock.lastCall![0].data).toMatchObject([{ prompt: "新题" }]);
    expect((await importFile()).status).toBe(201);
    expect(await finishedJob()).toMatchObject({ status: "completed", totalQuestions: 1 });
    expect(prisma.quizQuestion.createMany.mock.lastCall![0].data).toMatchObject([{ prompt: "导入的题", order: 2 }]);
  });
});

it("导入还在识别时任务发布了：一题都不写，说清为什么没导进去", async () => {
  statuses = ["draft"];
  aiGenerateJSON.mockImplementation(async () => {
    statuses = ["published"];
    return { questions: [{ type: "short_answer", prompt: "导入的题", points: 1 }] };
  });
  expect((await importFile()).status).toBe(201);
  expect(await finishedJob()).toEqual({ status: "failed", error: expect.stringContaining("任务就发布了") });
  expect(contentWrites()).toEqual([]);
});
