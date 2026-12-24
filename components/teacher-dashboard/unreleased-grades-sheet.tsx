"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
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
import { FeatureOpen } from "@/lib/usage/track-client";
import { errorText } from "@/lib/utils/error-text";

interface UnreleasedGroup {
  instanceId: string | null;
  title: string;
  className: string | null;
  submissions: Array<{ id: string; studentName: string; score: number | null; maxScore: number | null; reviewReason?: string | null }>;
}

// 对话记录对不上系统记录的作答先不给分，老师逐份复核评分后才能公布
const releasableIds = (subs: UnreleasedGroup["submissions"]) => subs.filter((s) => !s.reviewReason).map((s) => s.id);

interface UnreleasedData {
  total: number;
  listed: number;
  groups: UnreleasedGroup[];
  /** 已出分但不会自动公布、也不在一键公布里的：只给份数和去任务里逐份公布的入口 */
  held?: { total: number; tasks: Array<{ instanceId: string | null; title: string; className: string | null; count: number }> };
}

/**
 * 体检 D7：「需审核」里看已批改、还没公布的成绩，确认份数后一键公布。
 * 公布本身走现有的批量公布接口；新任务仍默认手动公布，这里只是把要做的事放到眼前。
 */
export function UnreleasedGradesSheet({
  open,
  onOpenChange,
  onReleased,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReleased: () => void;
}) {
  const [data, setData] = useState<UnreleasedData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ label: string; ids: string[] } | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    let aborted = false;
    (async () => {
      try {
        const res = await fetch("/api/lms/dashboard/unreleased");
        const json = await res.json();
        if (aborted) return;
        if (json.success) {
          setData(json.data);
          setError(null);
        } else setError(json.error?.message || "加载失败");
      } catch {
        if (!aborted) setError("网络错误，请稍后重试");
      }
    })();
    return () => {
      aborted = true;
    };
  }, [open, reloadKey]);

  async function release(ids: string[]) {
    setReleasing(true);
    try {
      let released = 0;
      for (let i = 0; i < ids.length; i += 500) {
        const res = await fetch("/api/submissions/batch-release", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ submissionIds: ids.slice(i, i + 500), released: true }),
        });
        const json = await res.json();
        if (!json.success) throw new Error(json.error?.message || "公布失败");
        released += json.data.released;
      }
      toast.success(`已公布 ${released} 份成绩`, { description: "学生现在能看到分数和评语，铃铛里也会收到通知。" });
      setConfirm(null);
      setReloadKey((k) => k + 1);
      onReleased();
    } catch (err) {
      toast.error(errorText(err, "公布失败"));
    } finally {
      setReleasing(false);
    }
  }

  const allIds = data?.groups.flatMap((g) => releasableIds(g.submissions)) ?? [];
  const heldCount = data?.groups.reduce((n, g) => n + g.submissions.filter((s) => s.reviewReason).length, 0) ?? 0;

  const held = data?.held;
  const heldNote =
    held && held.total > 0 ? (
      <section className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-[13px] text-ink-2" data-testid="held-unreleased-note">
        <p>
          另有 {held.total} 份已出分但不会自动公布，学生现在看不到（撤回过公布，或以前撤销批改后重新出分的）。下面的公布按钮不带它们，要到任务里「可公布」一栏逐份点「公布」。
        </p>
        <ul className="mt-1.5 space-y-1">
          {held.tasks.map((t) => (
            <li key={t.instanceId ?? t.title} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 truncate">
                {t.title}
                {t.className ? ` · ${t.className}` : ""} · {t.count} 份
              </span>
              {t.instanceId && (
                <Link href={`/teacher/instances/${t.instanceId}?tab=submissions`} className="shrink-0 font-medium text-brand hover:underline">
                  去逐份公布
                </Link>
              )}
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full sm:max-w-lg">
          <FeatureOpen feature="review_release" />
          <SheetHeader>
            <SheetTitle>待公布的成绩</SheetTitle>
            <SheetDescription>
              已批改、学生还看不到分数。确认没问题就公布，学生会收到通知。
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-6">
            {error ? (
              <p className="text-sm text-destructive">{error}</p>
            ) : !data ? (
              <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" />
                加载中...
              </div>
            ) : data.total === 0 ? (
              <>
                <p className={heldNote ? "py-4 text-center text-sm text-muted-foreground" : "py-12 text-center text-sm text-muted-foreground"}>
                  {heldNote ? "没有可以一键公布的成绩" : "没有待公布的成绩"}
                </p>
                {heldNote}
              </>
            ) : (
              <>
                {heldNote}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-paper-alt px-3 py-2">
                  <span className="text-[13px] text-ink-3">
                    共 {data.total} 份{data.listed < data.total ? `，下面先列最近 ${data.listed} 份` : ""}
                  </span>
                  <Button size="sm" onClick={() => setConfirm({ label: "全部", ids: allIds })} disabled={releasing || allIds.length === 0}>
                    <Send className="mr-1 size-3.5" />
                    全部公布（{allIds.length} 份）
                  </Button>
                </div>
                {heldCount > 0 && (
                  <p className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-[13px] text-ink-2" data-testid="review-held-note">
                    有 {heldCount} 份模拟对话要老师复核（AI 引用的学生原话对不上，或对话记录和系统记录对不上；鼠标停在名字上可看原因），AI 已先不给分。请点「逐份看」核对、手动评分后再公布；公布按钮会跳过这几份。
                  </p>
                )}
                {data.groups.map((group) => {
                  const groupIds = releasableIds(group.submissions);
                  return (
                  <section key={group.instanceId ?? group.title} className="rounded-lg border border-line p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink-2">{group.title}</p>
                        <p className="text-[12px] text-ink-4">
                          {group.className ? `${group.className} · ` : ""}
                          {group.submissions.length} 份待公布
                          {groupIds.length < group.submissions.length ? `，其中 ${group.submissions.length - groupIds.length} 份需复核` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {group.instanceId && (
                          <Button variant="ghost" size="sm" asChild>
                            <Link href={`/teacher/instances/${group.instanceId}?tab=submissions`}>逐份看</Link>
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={releasing || groupIds.length === 0}
                          onClick={() => setConfirm({ label: `「${group.title}」的`, ids: groupIds })}
                        >
                          公布这 {groupIds.length} 份
                        </Button>
                      </div>
                    </div>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {group.submissions.map((s) => (
                        <li
                          key={s.id}
                          title={s.reviewReason ?? undefined}
                          className={s.reviewReason ? "rounded bg-warn-soft px-2 py-0.5 text-[12px] text-ink-2" : "rounded bg-paper-alt px-2 py-0.5 text-[12px] text-ink-3"}
                        >
                          {s.studentName}{" "}
                          {s.reviewReason ? (
                            <span className="font-medium text-warn">需复核</span>
                          ) : (
                            <span className="tabular-nums text-ink-5">
                              {s.score ?? "—"}
                              {s.maxScore ? `/${s.maxScore}` : ""}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                  );
                })}
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!confirm} onOpenChange={(next) => !next && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认公布 {confirm?.ids.length ?? 0} 份成绩？</AlertDialogTitle>
            <AlertDialogDescription>
              将公布{confirm?.label} {confirm?.ids.length ?? 0} 份已批改的成绩。学生会立刻看到分数和评语，并在铃铛里收到通知。之后仍可以在任务里逐份撤回。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={releasing}>再看看</AlertDialogCancel>
            <AlertDialogAction
              disabled={releasing}
              data-usage="review_release:release"
              onClick={(e) => {
                e.preventDefault();
                if (confirm) release(confirm.ids);
              }}
            >
              {releasing ? <Loader2 className="mr-1 size-4 animate-spin" /> : null}
              确认公布
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
