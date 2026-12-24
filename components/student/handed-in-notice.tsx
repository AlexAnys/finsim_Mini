"use client";

import Link from "next/link";
import { CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { RedoTaskButton } from "@/components/student/redo-task-button";
import { redoAnswerHref } from "@/lib/utils/student-task-action";

/** 服务端随任务一起给学生的：自己交过几份、最近一份是哪份 */
export interface HandIns {
  count: number;
  latestSubmissionId: string | null;
  latestRequestId?: string | null;
}

/**
 * 交过的任务再打开作答页时先停在这里（从课表、通知进来，或交完刷新）。
 * 不直接打开新的作答：限时测验一打开就倒数，到点会自动交一份白卷，把原来的成绩盖掉。
 */
export function HandedInNotice({ instance, taskName, taskType, handIns }: {
  instance: { id: string; status: string; dueAt: string; attemptsAllowed: number | null };
  taskName: string;
  taskType: string;
  handIns: HandIns;
}) {
  const latest = handIns.latestSubmissionId;
  if (!latest) return null;
  const closed = instance.status === "closed";
  const usedUp = instance.attemptsAllowed !== null && handIns.count >= instance.attemptsAllowed;
  return (
    <Card className="mx-auto w-full max-w-lg">
      <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
        <CheckCircle className="size-8 text-success" />
        <div className="space-y-1.5">
          <p className="text-base font-semibold text-ink">你已经交过「{taskName}」</p>
          <p className="text-sm text-ink-4">
            {closed
              ? "这个任务已经结束了，不能再作答。你交的那份还在。"
              : usedUp
                ? `作答次数已经用完（${handIns.count}/${instance.attemptsAllowed}）。`
                : "可以去看交上去的那份；想重新作答，点「再做一次」。"}
          </p>
        </div>
        <Button asChild>
          <Link href={`/grades?focus=${latest}`}>看我交的那份</Link>
        </Button>
        {!usedUp && !closed && (
          <RedoTaskButton href={redoAnswerHref({ id: instance.id, taskType }, latest)} taskName={taskName} taskType={taskType} dueAt={instance.dueAt} />
        )}
      </CardContent>
    </Card>
  );
}
