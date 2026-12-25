import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
vi.mock("@/lib/db/prisma", () => ({ prisma: { aiToolSetting: { findUnique: vi.fn() }, aiRun: { create: vi.fn(), update: vi.fn() } } }));
vi.mock("ai", () => ({ generateText: vi.fn(), streamText: vi.fn() }));
import { generateText } from "ai";
import { prisma } from "@/lib/db/prisma";
import { TEXT_MODEL } from "@/lib/ai/text-model";
import { aiGenerateText, resolveMimoBaseUrl } from "@/lib/services/ai.service";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
  }
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("AI provider selection", () => {
  it("只有一处决定用哪个模型：老师存过 Pro、服务器上写着别的，都用 Flash", async () => {
    Object.assign(process.env, {
      DEEPSEEK_API_KEY: "deepseek-key", DEEPSEEK_MODEL: "deepseek-v4-pro", QWEN_API_KEY: "qwen-key",
      AI_PROVIDER: "qwen", AI_EVALUATION_PROVIDER: "qwen", AI_EVALUATION_MODEL: "deepseek-v4-pro", AI_FALLBACK_PROVIDER: "qwen",
    });
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue({ provider: "deepseek", model: "deepseek-v4-pro", thinking: "disabled" } as never);
    vi.mocked(prisma.aiRun.create).mockResolvedValue({ id: "run" } as never);
    vi.mocked(generateText).mockResolvedValue({ text: "好", usage: {} } as never);
    for (const feature of ["evaluation", "subjectiveGrade", "simulation", "taskDraft"] as const) {
      const onResolved = vi.fn();
      await aiGenerateText(feature, "teacher", "s", "p", { onResolved });
      expect(onResolved).toHaveBeenCalledWith(expect.objectContaining({ provider: "deepseek", model: "deepseek-flash" }));
    }
  });

  it("别处不再写用哪个模型：程序、部署脚本、服务器设置里都没有", () => {
    const names = "deepseek-(flash|v4|chat|reasoner)|AI_[A-Z_]+_(PROVIDER|MODEL)";
    const found = execFileSync("git", ["grep", "-nE", names, "--", "app", "lib", "components", "scripts", "docker-compose*.yml", ".env.example", ".github/workflows"], { encoding: "utf8" })
      .split("\n").filter(Boolean)
      .filter((line) => !/input: 0\.\d+, output:|:\s*\/\/ /.test(line)); // 价目表：以前的花费也要算
    expect(found.map((line) => line.split(":")[0])).toEqual(["lib/ai/text-model.ts"]);
    expect(TEXT_MODEL).toBe("deepseek-flash");
  });

  it("没配钥匙：直接报错，不拿空钥匙去请求", async () => {
    await expect(aiGenerateText("quizDraft", "teacher", "s", "p")).rejects.toThrow("AI_PROVIDER_NOT_CONFIGURED");
  });

  it("增强推理：老师开了只对批改这类后台功能生效，有人在等的功能一律关着", async () => {
    process.env.DEEPSEEK_API_KEY = "deepseek-key";
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue({ thinking: "enabled" } as never);
    vi.mocked(prisma.aiRun.create).mockResolvedValue({ id: "run" } as never);
    vi.mocked(generateText).mockResolvedValue({ text: "好", usage: {} } as never);
    for (const [feature, effort] of [["evaluation", "high"], ["simulation", "low"], ["studyBuddyReply", "low"]] as const) {
      await aiGenerateText(feature, "teacher", "s", "p");
      expect(vi.mocked(generateText).mock.lastCall![0].providerOptions).toEqual({ openai: { reasoningEffort: effort } });
    }
  });

  it("routes MiMo token-plan keys to the token-plan OpenAI-compatible base", () => {
    delete process.env.MIMO_BASE_URL;

    expect(resolveMimoBaseUrl("tp-test-key")).toBe("https://token-plan-cn.xiaomimimo.com/v1");
    expect(resolveMimoBaseUrl("sk-test-key")).toBe("https://api.xiaomimimo.com/v1");
  });
});
