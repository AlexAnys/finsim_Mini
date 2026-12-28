"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

/** 交过以后想重新作答：先说清楚会怎样，再打开新的作答 */
export function RedoTaskButton({ href, taskName, taskType, dueAt }: { href: string; taskName: string; taskType?: string | null; dueAt?: string | Date | null }) {
  const [late, setLate] = useState(false);
  return (
    <AlertDialog onOpenChange={(open) => { if (open) setLate(Boolean(dueAt) && new Date(dueAt!).getTime() < Date.now()); }}>
      <AlertDialogTrigger asChild>
        <button type="button" className="touch-target px-1 py-0.5 text-xs text-ink-4 underline-offset-2 hover:text-ink-2 hover:underline">
          再做一次
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>重新做「{taskName}」？</AlertDialogTitle>
          <AlertDialogDescription>
            会打开新的作答，之前交的那份还留着。再交一次后，老师看到的以最近一次批改完的成绩为准。
            {late && "现在已经过了截止时间，这次的成绩会扣 20%。"}
            {taskType === "quiz" && "如果测验有时间限制，打开后就开始计时，请在到时间之前交卷。有的测验到时间会自动交，没做完的也算一份。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>先不做</AlertDialogCancel>
          <AlertDialogAction asChild>
            <Link href={href}>再做一次</Link>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
