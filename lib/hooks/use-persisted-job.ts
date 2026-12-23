"use client";

import { useCallback, useEffect, useState } from "react";

export type AiToolKey =
  | "lessonPolish"
  | "ideologyMining"
  | "questionAnalysis"
  | "examCheck";

export interface PersistedAiResult {
  title: string;
  summary: string;
  sections: Array<{
    heading: string;
    diagnosis: string;
    suggestions: string[];
    examples: string[];
  }>;
  actionItems: string[];
  cautions: string[];
  gradingTable: Array<{
    student: string;
    question: string;
    score: string;
    feedback: string;
    uncertainty: string;
  }>;
  fallback?: boolean;
  fileReports?: Array<{
    fileName: string;
    status: string;
    error?: string;
    textLength: number;
  }>;
  searchStatus?: string;
}

export interface PersistedAsyncJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  progress: number;
  error?: string | null;
  result?: PersistedAiResult | null;
}

export interface PersistedJobInputs {
  text: string;
  teacherRequest: string;
  outputStyle: string;
  strictness: string;
  enableSearch: boolean;
}

export type ViewMode = "read" | "edit";

export interface PersistedJobState extends PersistedJobInputs {
  job: PersistedAsyncJob | null;
  result: PersistedAiResult | null;
  originalResult: PersistedAiResult | null;
  viewMode: ViewMode;
}

interface StoredEntry extends PersistedJobState {
  schemaVersion: 1;
  savedAt: number;
}

const SCHEMA_VERSION = 1 as const;
const TTL_MS = 24 * 60 * 60 * 1000;
export const PERSIST_KEY_PREFIX = "aiAssistant.lastJob.";
export const ACTIVE_TOOL_KEY = "aiAssistant.activeTool";

/** 键里带用户编号：老师共用电脑时，不能看到上一位粘贴的内容 */
export function buildPersistKey(toolKey: AiToolKey, userId: string): string {
  return `${PERSIST_KEY_PREFIX}${userId}.${toolKey}`;
}

const DEFAULT_STATE: PersistedJobState = {
  text: "",
  teacherRequest: "",
  outputStyle: "structured",
  strictness: "balanced",
  enableSearch: false,
  job: null,
  result: null,
  originalResult: null,
  viewMode: "read",
};

function safeParse(raw: string | null): StoredEntry | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw) as Partial<StoredEntry>;
    if (!obj || obj.schemaVersion !== SCHEMA_VERSION) return null;
    if (typeof obj.savedAt !== "number") return null;
    if (Date.now() - obj.savedAt > TTL_MS) return null;
    return obj as StoredEntry;
  } catch {
    return null;
  }
}

function readEntry(toolKey: AiToolKey, userId: string): PersistedJobState | null {
  if (typeof window === "undefined") return null;
  // 2026-12 以前的键不带用户编号，分不清是谁的，直接清掉
  window.localStorage.removeItem(PERSIST_KEY_PREFIX + toolKey);
  const raw = window.localStorage.getItem(buildPersistKey(toolKey, userId));
  const parsed = safeParse(raw);
  if (!parsed) {
    if (raw !== null) window.localStorage.removeItem(buildPersistKey(toolKey, userId));
    return null;
  }
  return {
    text: parsed.text,
    teacherRequest: parsed.teacherRequest,
    outputStyle: parsed.outputStyle,
    strictness: parsed.strictness,
    enableSearch: parsed.enableSearch,
    job: parsed.job,
    result: parsed.result,
    originalResult: parsed.originalResult,
    viewMode: parsed.viewMode === "edit" ? "edit" : "read",
  };
}

function writeEntry(toolKey: AiToolKey, userId: string, state: PersistedJobState): void {
  if (typeof window === "undefined" || !userId) return;
  const entry: StoredEntry = {
    schemaVersion: SCHEMA_VERSION,
    savedAt: Date.now(),
    ...state,
  };
  try {
    window.localStorage.setItem(buildPersistKey(toolKey, userId), JSON.stringify(entry));
  } catch {
    // 配额满或私密浏览模式，忽略
  }
}

export function clearPersistedJob(toolKey: AiToolKey, userId: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(buildPersistKey(toolKey, userId));
}

interface HookSlice {
  state: PersistedJobState;
  /** 这份内容是从哪个键读出来的 */
  forKey: string | null;
}

export function usePersistedJob(toolKey: AiToolKey, userId: string) {
  const key = buildPersistKey(toolKey, userId);
  const [slice, setSlice] = useState<HookSlice>({
    state: DEFAULT_STATE,
    forKey: null,
  });

  // Initial hydration & toolKey switch: read localStorage and apply.
  // This is a legitimate one-time SSR-safe hydration (Server returns DEFAULT_STATE,
  // client mounts and reads localStorage). Cascading renders here are intentional
  // and bounded by `forKey` guard.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSlice({ state: readEntry(toolKey, userId) ?? DEFAULT_STATE, forKey: key });
  }, [key, toolKey, userId]);

  // Cross-tab sync: respond to other tabs' writes by re-reading.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: StorageEvent) => {
      if (event.key !== key) return;
      setSlice({ state: readEntry(toolKey, userId) ?? DEFAULT_STATE, forKey: key });
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, [key, toolKey, userId]);

  const update = useCallback(
    (patch: Partial<PersistedJobState>) => {
      setSlice((prev) => {
        const nextState = { ...prev.state, ...patch };
        writeEntry(toolKey, userId, nextState);
        return { state: nextState, forKey: key };
      });
    },
    [key, toolKey, userId],
  );

  const reset = useCallback(() => {
    clearPersistedJob(toolKey, userId);
    setSlice({ state: DEFAULT_STATE, forKey: key });
  }, [key, toolKey, userId]);

  const hydrated = slice.forKey === key;
  return { state: slice.state, hydrated, update, reset };
}

export function readActiveTool(): AiToolKey | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(ACTIVE_TOOL_KEY);
  if (raw === "lessonPolish" || raw === "ideologyMining" || raw === "questionAnalysis" || raw === "examCheck") {
    return raw;
  }
  return null;
}

export function writeActiveTool(toolKey: AiToolKey): void {
  if (typeof window === "undefined") return;
  try {
    // eslint-disable-next-line finsim/storage-key-needs-user -- 只记上次开的是哪个工具，和人无关
    window.localStorage.setItem(ACTIVE_TOOL_KEY, toolKey);
  } catch {
    // ignore
  }
}
