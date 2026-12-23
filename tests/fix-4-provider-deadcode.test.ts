vi.mock("@/lib/db/prisma", () => ({ prisma: { aiToolSetting: { upsert: vi.fn().mockResolvedValue({}) } } }));
vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn(async () => ({ session: { user: { id: "teacher", role: "teacher" } } })) }));
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  getProviderConfig,
  getProviderForFeature,
} from "@/lib/services/ai.service";
import { POST as testConnection } from "@/app/api/ai/tool-settings/test-connection/route";
import { buildJsonRequest } from "./_fixtures/requests";
import {
  AI_PROVIDER_OPTIONS,
  upsertAiToolSetting,
} from "@/lib/services/ai-tool-settings.service";

/**
 * Fix 4 (review fixes batch 1) · Provider 死代码删除
 *
 * 历史问题（spec L149）:
 *   - ai.service.ts:151 强制 `requestedProviderName === "mimo" ? requestedProviderName : "mimo"`
 *   - ai.service.ts:168 fallback 同样强制
 *   - ai-tool-settings.service.ts:160 schema 只 enum(["mimo"])
 *   - UI 下拉只有 mimo 但 .env.example 列 5 个 provider
 * 老师选了 qwen/deepseek 实际仍走 mimo（"幽灵设置"，对用户撒谎）。
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  for (const key of Object.keys(process.env)) if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("Fix 4 · ai.service 不再强制改写 provider", () => {
  it("getProviderConfig 新增 gemini case（5 provider 齐备）", () => {
    process.env.GEMINI_API_KEY = "gemini-key";
    const cfg = getProviderConfig("gemini");
    expect(cfg).not.toBeNull();
    expect(cfg!.name).toBe("gemini");
    expect(cfg!.apiKey).toBe("gemini-key");
    expect(cfg!.baseURL).toMatch(/generativelanguage|gemini/i);
  });

  it("getProviderForFeature 真生效：5 provider 都能拿到正确 config", () => {
    process.env.MIMO_API_KEY = "mk";
    process.env.QWEN_API_KEY = "qk";
    process.env.DEEPSEEK_API_KEY = "dk";
    process.env.GEMINI_API_KEY = "gk";
    process.env.OPENAI_API_KEY = "ok";

    for (const provider of ["mimo", "qwen", "deepseek", "gemini", "openai"] as const) {
      const out = getProviderForFeature("simulation", { provider });
      expect(out.provider.name).toBe(provider);
      expect(out.provider.apiKey).not.toBe("");
    }
  });

  it("缺 key + 无 fallback → throw AI_PROVIDER_NOT_CONFIGURED（不再 silent keyless）", () => {
    delete process.env.QWEN_API_KEY;
    delete process.env.MIMO_API_KEY;
    delete process.env.AI_FALLBACK_PROVIDER;
    delete process.env.AI_PROVIDER;
    expect(() => getProviderForFeature("quizDraft", { provider: "qwen" })).toThrow(
      /AI_PROVIDER_NOT_CONFIGURED/,
    );
  });

  it("isModelCompatible 加 gemini 校验（gemini-* 前缀通过）", () => {
    process.env.GEMINI_API_KEY = "gk";
    delete process.env.AI_PROVIDER;
    // requestedModel=gemini-2.5-flash 应被接受
    const out = getProviderForFeature("simulation", {
      provider: "gemini",
      model: "gemini-2.5-flash",
    });
    expect(out.provider.name).toBe("gemini");
    expect(out.model).toBe("gemini-2.5-flash");
  });
});

describe("Fix 4 · ai-tool-settings.service 5 provider 真实开放", () => {
  it("AI_PROVIDER_OPTIONS 包含 5 个 provider（mimo + qwen + deepseek + gemini + openai）", () => {
    expect(AI_PROVIDER_OPTIONS.map((p) => p.value)).toEqual([
      "mimo",
      "qwen",
      "deepseek",
      "gemini",
      "openai",
    ]);
    // 每个都有中文 label + description（教师 UI 渲染用）
    for (const p of AI_PROVIDER_OPTIONS) {
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.description.length).toBeGreaterThan(0);
    }
  });

  it("upsertAiToolSetting 接受 5 个 provider value（不再 AI_PROVIDER_NOT_FOUND 拒绝）", async () => {
    // 注：这里只校验 zod 不抛 AI_PROVIDER_NOT_FOUND；真实 DB 写不在 vitest 范围。
    // upsertAiToolSetting 在 invalid provider 时 throw AI_PROVIDER_NOT_FOUND 是早期校验。
    // 用 try/catch 区分校验拒绝 vs prisma 调用失败。
    for (const p of ["mimo", "qwen", "deepseek", "gemini", "openai"] as const) {
      let validationError = false;
      try {
        await upsertAiToolSetting("test-teacher-id", {
          toolKey: "simulationChat",
          provider: p,
        });
      } catch (err) {
        // prisma 失败（连接不上 DB / teacher 不存在）是 OK 的；validation 拒绝才是 fail
        if (err instanceof Error && err.message === "AI_PROVIDER_NOT_FOUND") {
          validationError = true;
        }
      }
      expect(validationError).toBe(false);
    }
  });
});

describe("测试连接", () => {
  it("没配密钥：直接说清楚缺哪个，不去调 AI", async () => {
    const response = await testConnection(buildJsonRequest("/api/ai/tool-settings/test-connection", "POST", { provider: "qwen" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "AI_PROVIDER_KEY_MISSING", message: expect.stringContaining("QWEN_API_KEY") });
  });
});
