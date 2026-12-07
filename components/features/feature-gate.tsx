"use client";

import type { ReactNode } from "react";
import { useFeature } from "@/lib/hooks/use-feature";
import { isEntryVisible } from "@/lib/features/entries";

/** 带试做开关的入口：开关对当前用户打开才显示；没有开关的直接显示 */
export function FeatureGate({ flag, children }: { flag: string | null; children: ReactNode }) {
  if (!flag) return <>{children}</>;
  return <FlaggedGate flag={flag}>{children}</FlaggedGate>;
}

function FlaggedGate({ flag, children }: { flag: string; children: ReactNode }) {
  const enabled = useFeature(flag);
  return isEntryVisible({ flag }, enabled) ? <>{children}</> : null;
}
