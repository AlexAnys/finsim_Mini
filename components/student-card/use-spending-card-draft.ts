"use client";

import { useCallback, useEffect, useState } from "react";
import {
  emptySpendingAnswer,
  spendingCardAnswerSchema,
  type SpendingCardAnswer,
  type SpendingCardConfig,
} from "@/lib/student-card/spending";

/**
 * 学生作答卡的草稿：存在浏览器里，刷新页面不丢（和对话草稿同一个 key 前缀，按用户 / 预览隔离）。
 * 卡片设置变了（笔数不同）就丢弃旧草稿重新开始。
 */
export function useSpendingCardDraft(config: SpendingCardConfig | null, storageKey: string) {
  const [answer, setAnswerState] = useState<SpendingCardAnswer | null>(() => {
    if (!config) return null;
    if (typeof window !== "undefined") {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = spendingCardAnswerSchema.safeParse(JSON.parse(raw));
          if (parsed.success && parsed.data.items.length === config.items.length) return parsed.data;
        }
      } catch {
        // 草稿坏了就重新开始
      }
    }
    return emptySpendingAnswer(config);
  });

  useEffect(() => {
    if (answer && typeof window !== "undefined") localStorage.setItem(storageKey, JSON.stringify(answer));
  }, [answer, storageKey]);

  const setAnswer = useCallback((update: (prev: SpendingCardAnswer) => SpendingCardAnswer) => {
    setAnswerState((prev) => (prev ? update(prev) : prev));
  }, []);

  /** 学生改了卡片内容：客户之前的表态不再算数，回到「初稿」，要重新发给客户确认。 */
  const edit = useCallback((update: (prev: SpendingCardAnswer) => SpendingCardAnswer) => {
    setAnswer((prev) => {
      const next = update(prev);
      return prev.status === "confirmed" || prev.status === "objection" ? { ...next, status: "draft" } : next;
    });
  }, [setAnswer]);

  const reset = useCallback(() => {
    if (typeof window !== "undefined") localStorage.removeItem(storageKey);
    setAnswerState(config ? emptySpendingAnswer(config) : null);
  }, [config, storageKey]);

  const clear = useCallback(() => {
    if (typeof window !== "undefined") localStorage.removeItem(storageKey);
  }, [storageKey]);

  return { answer, setAnswer, edit, reset, clear };
}
