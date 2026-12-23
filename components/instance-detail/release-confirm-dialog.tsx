"use client";

// 批量公布的确认框（TEACH-B）：「公布本组」和全部列表里的「批量公布」共用。
// 列出人数和名单，只发名单里的这些；确认时服务端还会再核对一次资格，
// 期间被撤回、已公布、重新进入批改或转为需复核的不会发出（老师复评后仍可公布的按最新成绩发出），人数和通知按实际公布的算。

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { ReleasePlan } from "./progress-groups";

export interface ReleaseConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 打开时定下的公布范围（之后列表再变也只发这些） */
  plan: ReleasePlan;
  title: string;
  /** 「「可公布」这一组的」/「你勾选的」等 */
  scope: string;
  onConfirm: (ids: string[]) => void;
}

export function ReleaseConfirmDialog({ open, onOpenChange, plan, title, scope, onConfirm }: ReleaseConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {`只公布${scope} ${plan.ids.length} 份，共 ${plan.students.length} 名学生。未出分、需复核、已公布的不会发出`}
            {plan.heldBack > 0 ? `；另有 ${plan.heldBack} 份不会自动公布的（撤回过公布，或以前撤销批改后重新出分的）也不在其中，要逐份点「公布」` : ""}
            {"。确认时会再核对一次：这期间被撤回、已公布、重新进入批改或转为需复核的不会发出；老师复评后仍可公布的，按复评后的最新成绩发出。公布后学生能看到分数和评语，并收到站内通知。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul
          className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line bg-paper-alt px-3 py-2 text-[13px] text-ink-2"
          aria-label="公布名单"
          data-testid="release-roster"
        >
          {plan.students.map((s) => (
            <li key={s.id}>{s.name}</li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={plan.ids.length === 0}
            onClick={() => {
              if (plan.ids.length > 0) onConfirm(plan.ids);
            }}
          >
            确认公布 {plan.ids.length} 份
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
