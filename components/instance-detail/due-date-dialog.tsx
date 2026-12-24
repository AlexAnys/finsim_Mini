"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isFutureInput, isoToLocalInput } from "@/lib/utils/local-datetime";

/** 发布以后改截止时间。没批的按新时间算迟交，批过的分不变，所以保存前把不会跟着变的说清楚 */
export function DueDateDialog({ dueAt, penalized, autoReleaseAt, onSave, onClose }: {
  dueAt: string;
  /** 已经扣了迟交分的有几份；提交列表没读出来时是 null */
  penalized: number | null;
  /** 定了自动公布时的公布时间 */
  autoReleaseAt: string | null;
  /** 失败时自己提示并抛错，窗口留着 */
  onSave: (dueAt: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(() => isoToLocalInput(dueAt));
  const [saving, setSaving] = useState(false);
  const future = isFutureInput(value);

  async function save() {
    setSaving(true);
    try {
      await onSave(new Date(value).toISOString());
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
          <DialogDescription>还没批的，批的时候按新的时间算迟不迟交。想现在就结束，用「关闭任务」。</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="due-at">新的截止时间</Label>
          <Input id="due-at" type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} disabled={saving} />
          {!future && <p className="text-xs text-destructive">截止时间要晚于现在</p>}
        </div>
        {penalized !== 0 && (
          <p className="text-sm text-ink-3">
            {penalized === null ? "已经扣了迟交分的" : `有 ${penalized} 份已经扣了迟交分`}，改时间不会退回来。要退，打开那一份，把分改回原始得分。
          </p>
        )}
        {future && autoReleaseAt && new Date(autoReleaseAt) < new Date(value) && (
          <p className="text-sm text-ink-3">
            成绩定在 {new Date(autoReleaseAt).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })} 自动公布，早于新的截止时间，要改请到公布设置。
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>取消</Button>
          <Button onClick={save} disabled={saving || !future || value === isoToLocalInput(dueAt)}>
            {saving && <Loader2 className="size-4 mr-2 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
