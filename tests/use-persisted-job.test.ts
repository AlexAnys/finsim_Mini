import { describe, it, expect, beforeEach, afterEach } from "vitest";

/**
 * Unit C1-B · r1a · usePersistedJob hook
 * - 运行时纯函数测试（buildPersistKey / clearPersistedJob / readActiveTool / writeActiveTool）
 *   通过临时给 globalThis 桩入 localStorage + window 实现 node 环境运行
 */

function createMockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  } as Storage;
}

interface WindowStub {
  localStorage: Storage;
  addEventListener: () => void;
  removeEventListener: () => void;
}

describe("Unit C1-B r1a · usePersistedJob 运行时（mock storage）", () => {
  let originalWindow: unknown;
  let originalLocalStorage: unknown;

  beforeEach(() => {
    originalWindow = (globalThis as { window?: unknown }).window;
    originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
    const storage = createMockStorage();
    const win: WindowStub = {
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as unknown as { window: WindowStub }).window = win;
    (globalThis as unknown as { localStorage: Storage }).localStorage = storage;
  });

  afterEach(() => {
    (globalThis as { window?: unknown }).window = originalWindow;
    (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
  });

  it("每位老师、每个工具各存各的：共用电脑时看不到上一位粘贴的内容", async () => {
    const { buildPersistKey } = await import("@/lib/hooks/use-persisted-job");
    const keys = [buildPersistKey("lessonPolish", "t1"), buildPersistKey("lessonPolish", "t2"), buildPersistKey("examCheck", "t1")];
    expect(new Set(keys).size).toBe(3);
  });

  it("clearPersistedJob 只删这位老师这个工具的", async () => {
    const mod = await import("@/lib/hooks/use-persisted-job");
    const storage = (globalThis as { localStorage: Storage }).localStorage;
    storage.setItem(mod.buildPersistKey("lessonPolish", "t1"), "x");
    storage.setItem(mod.buildPersistKey("examCheck", "t1"), "y");
    mod.clearPersistedJob("lessonPolish", "t1");
    expect(storage.getItem(mod.buildPersistKey("lessonPolish", "t1"))).toBeNull();
    expect(storage.getItem(mod.buildPersistKey("examCheck", "t1"))).toBe("y");
  });

  it("readActiveTool 返回 null 当无值，writeActiveTool 写入后能读回", async () => {
    const mod = await import("@/lib/hooks/use-persisted-job");
    expect(mod.readActiveTool()).toBeNull();
    mod.writeActiveTool("ideologyMining");
    expect(mod.readActiveTool()).toBe("ideologyMining");
  });

  it("readActiveTool 拒绝非法值", async () => {
    const mod = await import("@/lib/hooks/use-persisted-job");
    const storage = (globalThis as { localStorage: Storage }).localStorage;
    storage.setItem(mod.ACTIVE_TOOL_KEY, "notARealTool");
    expect(mod.readActiveTool()).toBeNull();
  });
});
