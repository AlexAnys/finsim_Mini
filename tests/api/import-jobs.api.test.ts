/**
 * POST /api/import-jobs（题库文件导入）
 *
 * 导入的题目会直接写进 taskId 对应的测验，所以只有这个测验的创建者（或管理员）能导。
 * 用真实的归属检查 + 假数据库；被拒绝时不能留下文件，也不能建导入任务。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fixtureUsers, mockAuthError, mockAuthResult } from "../_fixtures/users";

const { save } = vi.hoisted(() => ({ save: vi.fn() }));

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { task: { findUnique: vi.fn() }, taskInstance: { count: vi.fn(async () => 0) } } }));
vi.mock("@/lib/services/import-job.service", () => ({ createImportJob: vi.fn() }));
vi.mock("@/lib/services/storage.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/services/storage.service")>()),
  getStorage: () => ({ save }),
}));

import { requireRole } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";
import { createImportJob } from "@/lib/services/import-job.service";
import { POST } from "@/app/api/import-jobs/route";

const taskId = "00000000-0000-4000-8000-00000000f001";

function importRequest(task: string | File | null = taskId) {
  const body = new FormData();
  body.set("file", new File(["1. 单选题"], "题库.pdf", { type: "application/pdf" }));
  if (task !== null) body.set("taskId", task);
  return new NextRequest("http://localhost:3000/api/import-jobs", { method: "POST", body });
}

function quizOwnedBy(creatorId: string, taskType = "quiz") {
  vi.mocked(prisma.task.findUnique).mockResolvedValue({ id: taskId, creatorId, taskType } as never);
}

async function expectRejected(status: number, code: string, request = importRequest()) {
  const res = await POST(request);
  expect(res.status).toBe(status);
  expect((await res.json()).error.code).toBe(code);
  expect(save).not.toHaveBeenCalled();
  expect(createImportJob).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  save.mockResolvedValue({ filePath: "2026-12-22/bank.pdf" });
  vi.mocked(createImportJob).mockResolvedValue({ id: "job-1", status: "uploaded" } as never);
  vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
});

describe("POST /api/import-jobs", () => {
  it("测验的创建者可以导入", async () => {
    quizOwnedBy(fixtureUsers.teacher1.id);
    const res = await POST(importRequest());
    expect(res.status).toBe(201);
    expect(createImportJob).toHaveBeenCalledWith({
      teacherId: fixtureUsers.teacher1.id,
      taskId,
      fileName: "题库.pdf",
      filePath: "2026-12-22/bank.pdf",
    });
  });

  it("别的老师不能往这个测验里导题", async () => {
    quizOwnedBy(fixtureUsers.teacher2.id);
    await expectRejected(403, "FORBIDDEN");
  });

  it("管理员可以替老师导入", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    quizOwnedBy(fixtureUsers.teacher2.id);
    expect((await POST(importRequest())).status).toBe(201);
  });

  it("任务不存在时返回 404", async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue(null);
    await expectRejected(404, "NOT_FOUND");
  });

  it("不是测验的任务不能导题", async () => {
    quizOwnedBy(fixtureUsers.teacher1.id, "simulation");
    await expectRejected(400, "TASK_TYPE_MISMATCH");
  });

  it("没写任务、任务写成了文件，都在存文件之前退回", async () => {
    await expectRejected(400, "VALIDATION_ERROR", importRequest(null));
    await expectRejected(400, "VALIDATION_ERROR", importRequest(new File(["x"], "x.pdf")));
    expect(prisma.task.findUnique).not.toHaveBeenCalled();
  });

  it("就算角色检查放行了学生，归属检查也会拦下", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    quizOwnedBy(fixtureUsers.studentA1.id);
    await expectRejected(403, "FORBIDDEN");
  });

  it("学生和未登录的人进不来", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthError(403, "FORBIDDEN", "没有权限") as never);
    await expectRejected(403, "FORBIDDEN");
    vi.mocked(requireRole).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录") as never);
    await expectRejected(401, "UNAUTHORIZED");
    expect(prisma.task.findUnique).not.toHaveBeenCalled();
  });
});
