"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isFutureInput, isoToLocalInput } from "@/lib/utils/local-datetime";

/** 发布以后改截止时间。没批的按新时间算迟交，批过的分不变，所以保存前把不会跟着变的说清楚 */
export function DueDateDialog({ dueAt, status, penalized, autoReleaseAt, onSave, onClose }: {
  dueAt: string;
  /** 任务进行中、关闭了：关闭的改了时间学生也交不了，要说清 */
  status: string;
  /** 已经扣了迟交分的有几份；提交列表没读出来时是 null */
  penalized: number | null;
  /** 定了自动公布时的公布时间 */
  autoReleaseAt: string | null;
  /** 失败时自己提示并抛错，窗口留着。remind：改早了，存好以后催一次还没交的学生，他们手里那条通知写的是旧时间 */
  onSave: (dueAt: string, remind: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const current = isoToLocalInput(dueAt);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const future = isFutureInput(value);
  const remind = future && status === "published" && value < current;

  async function save() {
    setSaving(true);
    try {
      await onSave(new Date(value).toISOString(), remind);
      onClose();
    } catch {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>改截止时间</DialogTitle>
          <DialogDescription>
            还没批的，批的时候按新的时间算迟不迟交。
            {status === "closed" ? "任务已经关闭，还要点「重新开放」，学生才能交。" : "想现在就结束，用「⋯」里的「关闭任务」。"}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="due-at">新的截止时间</Label>
          <Input id="due-at" type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} disabled={saving} />
          {!future && <p className="text-xs text-destructive">截止时间要晚于现在</p>}
          {remind && <p className="text-xs text-ink-4">比原来早，保存后会提醒还没交的学生。</p>}
        </div>
        {penalized !== 0 && (
          <p className="text-sm text-ink-3">
            {penalized === null ? "已经扣了迟交分的" : `有 ${penalized} 份已经扣了迟交分`}，改时间不会退回来。要退，逐份打开，按扣分前的原始得分保存。
          </p>
        )}
        {future && autoReleaseAt && new Date(autoReleaseAt) < new Date(value) && (
          <p className="text-sm text-ink-3">
            成绩定在 {new Date(autoReleaseAt).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })} 自动公布，早于新的截止时间，要改请到公布设置。
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>取消</Button>
          <Button onClick={save} disabled={saving || !future || value === current}>
            {saving && <Loader2 className="size-4 mr-2 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
