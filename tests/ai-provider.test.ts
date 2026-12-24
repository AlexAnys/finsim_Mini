import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
vi.mock("@/lib/db/prisma", () => ({ prisma: { aiToolSetting: { findUnique: vi.fn() }, aiRun: { create: vi.fn(), update: vi.fn() } } }));
vi.mock("ai", () => ({ generateText: vi.fn(), streamText: vi.fn() }));
import { generateText } from "ai";
import { prisma } from "@/lib/db/prisma";
import { TEXT_MODEL } from "@/lib/ai/text-model";
import { aiGenerateText, getProviderConfig, getProviderOptions, resolveMimoBaseUrl } from "@/lib/services/ai.service";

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
  it("supports Xiaomi MiMo as an OpenAI-compatible provider", () => {
    process.env.MIMO_API_KEY = "test-key";
    process.env.MIMO_BASE_URL = "https://api.xiaomimimo.com/v1";

    const provider = getProviderConfig("mimo");

    expect(provider).toMatchObject({
      name: "mimo",
      apiKey: "test-key",
      baseURL: "https://api.xiaomimimo.com/v1",
    });
  });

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

  it("routes MiMo token-plan keys to the token-plan OpenAI-compatible base", () => {
    delete process.env.MIMO_BASE_URL;

    expect(resolveMimoBaseUrl("tp-test-key")).toBe("https://token-plan-cn.xiaomimimo.com/v1");
    expect(resolveMimoBaseUrl("sk-test-key")).toBe("https://api.xiaomimimo.com/v1");
  });

  it("sends MiMo reasoningEffort=low by default (MiMo API 拒 'none' 后) + Qwen SDK-safe thinking marker", () => {
    // 历史曾用 `thinking: { type: 'disabled' }`，但 @ai-sdk/openai 白名单不接受
    // 该字段（SDK 静默吞掉），导致 MiMo 默认开启 reasoning。改用 SDK 白名单内
    // 的标准 reasoningEffort（序列化为 reasoning_effort 下发）。
    const mimo = {
      name: "mimo" as const,
      apiKey: "test-key",
      baseURL: "https://api.xiaomimimo.com/v1",
    };
    const qwen = {
      name: "qwen" as const,
      apiKey: "test-key",
      baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    };

    expect(getProviderOptions(mimo)).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(getProviderOptions(qwen)).toEqual({
      openai: { reasoningEffort: "low" },
    });
  });
});
