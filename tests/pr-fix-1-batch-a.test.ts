import { describe, it, expect, vi, beforeEach } from "vitest";

describe("PR-FIX-1 error code mapping", () => {
  it("maps CLASS_COURSE_MISMATCH / CHAPTER_COURSE_MISMATCH / TASK_INSTANCE_REQUIRED", async () => {
    const { handleServiceError } = await import("@/lib/api-utils");
    {
      const r = handleServiceError(new Error("CLASS_COURSE_MISMATCH"));
      expect(r.status).toBe(400);
    }
    {
      const r = handleServiceError(new Error("CHAPTER_COURSE_MISMATCH"));
      expect(r.status).toBe(400);
    }
    {
      const r = handleServiceError(new Error("TASK_INSTANCE_REQUIRED"));
      expect(r.status).toBe(400);
    }
  });

  it("maps AGGREGATE_IN_PROGRESS to 429", async () => {
    const { handleServiceError } = await import("@/lib/api-utils");
    const r = handleServiceError(new Error("AGGREGATE_IN_PROGRESS"));
    expect(r.status).toBe(429);
  });

  it("maps AGGREGATE_TOO_FREQUENT to 429", async () => {
    const { handleServiceError } = await import("@/lib/api-utils");
    const r = handleServiceError(new Error("AGGREGATE_TOO_FREQUENT"));
    expect(r.status).toBe(429);
  });

  it("maps INPUT_TOO_LARGE to 400", async () => {
    const { handleServiceError } = await import("@/lib/api-utils");
    const r = handleServiceError(new Error("INPUT_TOO_LARGE"));
    expect(r.status).toBe(400);
  });
});

describe("PR-1 D · logAuditEvent default-on + actorRole", () => {
  // PR-1 D: ENABLE_AUDIT_LOGS env gate removed; logAuditEvent 必写、actorRole 必填
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("writes AuditLog when ENABLE_AUDIT_LOGS=false (env gate removed)", async () => {
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {
        auditLog: { create: vi.fn().mockResolvedValue({ id: "log-1" }) },
      },
    }));
    const { logAuditEvent } = await import("@/lib/services/audit.service");
    const { prisma } = await import("@/lib/db/prisma");
    const oldEnv = process.env.ENABLE_AUDIT_LOGS;
    process.env.ENABLE_AUDIT_LOGS = "false";

    await logAuditEvent({
      action: "course.update",
      actorRole: "owner",
      actorId: "t1",
      targetId: "c1",
      targetType: "course",
    });

    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const callArg = (prisma.auditLog.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArg.data.action).toBe("course.update");
    expect(callArg.data.metadata.actorRole).toBe("owner");
    process.env.ENABLE_AUDIT_LOGS = oldEnv;
  });

  it("writes AuditLog when ENABLE_AUDIT_LOGS unset", async () => {
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {
        auditLog: { create: vi.fn().mockResolvedValue({ id: "log-2" }) },
      },
    }));
    const { logAuditEvent } = await import("@/lib/services/audit.service");
    const { prisma } = await import("@/lib/db/prisma");
    const oldEnv = process.env.ENABLE_AUDIT_LOGS;
    delete process.env.ENABLE_AUDIT_LOGS;

    await logAuditEvent({
      action: "test.action",
      actorRole: "admin",
      actorId: "u1",
    });

    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    process.env.ENABLE_AUDIT_LOGS = oldEnv;
  });

  it("actorRole 写入 metadata（兼容现有 admin/audit UI 读路径）", async () => {
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {
        auditLog: { create: vi.fn().mockResolvedValue({ id: "log-3" }) },
      },
    }));
    const { logAuditEvent } = await import("@/lib/services/audit.service");
    const { prisma } = await import("@/lib/db/prisma");

    await logAuditEvent({
      action: "x",
      actorRole: "collaborator",
      actorId: "y",
      metadata: { foo: "bar" },
    });

    const callArg = (prisma.auditLog.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArg.data.metadata).toEqual({ foo: "bar", actorRole: "collaborator" });
  });

  it("gracefully handles DB write failure (no throw)", async () => {
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {
        auditLog: { create: vi.fn().mockRejectedValue(new Error("DB down")) },
      },
    }));
    const { logAuditEvent } = await import("@/lib/services/audit.service");
    await expect(
      logAuditEvent({ action: "x", actorRole: "owner", actorId: "y" }),
    ).resolves.toBeUndefined();
  });

  it("logAuditEventWithCourseRole 自动推导 actorRole 从 courseId+userId", async () => {
    vi.doMock("@/lib/db/prisma", () => ({
      prisma: {
        auditLog: { create: vi.fn().mockResolvedValue({ id: "log-4" }) },
        course: {
          findUnique: vi.fn().mockResolvedValue({ createdBy: "user-1" }),
        },
        courseTeacher: { findUnique: vi.fn() },
      },
    }));
    const { logAuditEventWithCourseRole } = await import(
      "@/lib/services/audit.service"
    );
    const { prisma } = await import("@/lib/db/prisma");

    await logAuditEventWithCourseRole({
      action: "course.delete",
      actorId: "user-1",
      userRole: "teacher",
      courseId: "course-1",
    });

    const callArg = (prisma.auditLog.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArg.data.metadata.actorRole).toBe("owner");
  });
});
