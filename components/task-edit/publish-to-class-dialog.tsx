"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isoToLocalInput } from "@/lib/utils/local-datetime";

type ClassRow = { id: string; name: string };
type Course = { id: string; courseTitle: string; class: ClassRow; classes: Array<{ class: ClassRow }> };
type Chapter = { id: string; title: string; sections: Array<{ id: string; title: string }> };
type Source = { title: string; description: string | null; courseId: string | null; slot: string | null; attemptsAllowed: number | null };

const NO_SECTION = "none";
const TWO_WEEKS = 14 * 86_400_000;

const classesOf = (course?: Course) =>
  course ? [...new Map([course.class, ...course.classes.map((row) => row.class)].map((row) => [row.id, row])).values()] : [];

async function call(url: string, body?: Record<string, unknown>) {
  const res = await fetch(url, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!json?.success) throw new Error(json?.error?.message || "操作失败，请稍后重试");
  return json.data;
}
const reason = (err: unknown) => (err instanceof TypeError ? "网络错误，请稍后重试" : (err as Error).message);

/** 把正在看的这个班用的那一份，再发给另一个班。新班有自己的一份，之后各改各的 */
export function PublishToClassDialog({ taskId, taskType, from, sentTo, onClose, onSent }: {
  taskId: string;
  taskType: string;
  from: { id: string; label: string };
  /** 已经有这个任务的班 */
  sentTo: string[];
  onClose: () => void;
  onSent: (instanceId: string) => void;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState("");
  const [classId, setClassId] = useState("");
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [sectionId, setSectionId] = useState(NO_SECTION);
  const [dueAt, setDueAt] = useState(() => isoToLocalInput(new Date(Date.now() + TWO_WEEKS).toISOString()));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([call(`/api/lms/task-instances/${from.id}`), call("/api/lms/courses?take=200")])
      .then(([instance, rows]: [Source, Course[]]) => {
        setSource(instance);
        setCourses(rows);
        setCourseId(rows.find((course) => course.id === instance.courseId)?.id ?? "");
      })
      .catch((err) => setError(reason(err)));
  }, [from.id]);

  useEffect(() => {
    if (!courseId) return;
    let current = true;
    call(`/api/lms/courses/${courseId}`)
      .then((course: { chapters: Chapter[] }) => { if (current) setChapters(course.chapters); })
      .catch((err) => { if (current) setError(reason(err)); });
    return () => { current = false; };
  }, [courseId]);

  function changeCourse(id: string) {
    setCourseId(id);
    setClassId("");
    setChapters([]);
    setSectionId(NO_SECTION);
    setError(null);
  }

  async function send() {
    if (!source) return;
    setSending(true);
    setError(null);
    try {
      const chapter = chapters.find((row) => row.sections.some((section) => section.id === sectionId));
      const created = await call("/api/lms/task-instances", {
        fromInstanceId: from.id, taskId, taskType, courseId, classId,
        title: source.title,
        description: source.description ?? undefined,
        attemptsAllowed: source.attemptsAllowed ?? undefined,
        ...(chapter && { chapterId: chapter.id, sectionId, slot: source.slot ?? "post" }),
        dueAt: new Date(dueAt).toISOString(),
      });
      try {
        await call(`/api/lms/task-instances/${created.id}/publish`, {});
        toast.success("已发布，这个班的学生现在就能看到");
      } catch (err) {
        toast.error(`已经放进这个班，但还没发布，请到班级页点「发布」。${reason(err)}`);
      }
      onSent(created.id);
    } catch (err) {
      setError(reason(err));
      setSending(false);
    }
  }

  const classes = classesOf(courses.find((course) => course.id === courseId));
  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>再发给一个班</DialogTitle>
          <DialogDescription>
            发过去的是「{from.label}」正在用的内容。新的班有自己的一份，之后各改各的，互不影响。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="to-course">课程</Label>
            <Select value={courseId} onValueChange={changeCourse} disabled={!source || sending}>
              <SelectTrigger id="to-course" className="w-full"><SelectValue placeholder={source || error ? "选一门课" : "加载中…"} /></SelectTrigger>
              <SelectContent>
                {courses.map((course) => <SelectItem key={course.id} value={course.id}>{course.courseTitle}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="to-class">班级</Label>
            <Select value={classId} onValueChange={setClassId} disabled={!courseId || sending}>
              <SelectTrigger id="to-class" className="w-full"><SelectValue placeholder="选一个班" /></SelectTrigger>
              <SelectContent>
                {classes.map((row) => (
                  <SelectItem key={row.id} value={row.id}>{row.name}{sentTo.includes(row.id) && "（已经有这个任务）"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="to-section">章节</Label>
            <Select value={sectionId} onValueChange={setSectionId} disabled={!courseId || sending}>
              <SelectTrigger id="to-section" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_SECTION}>不放进章节</SelectItem>
                {chapters.flatMap((chapter) => chapter.sections.map((section) => (
                  <SelectItem key={section.id} value={section.id}>{chapter.title} / {section.title}</SelectItem>
                )))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="to-due">截止时间</Label>
            <Input id="to-due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} disabled={sending} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={sending}>取消</Button>
          <Button onClick={send} disabled={sending || !classId || !dueAt}>
            {sending && <Loader2 className="size-4 mr-2 animate-spin" />}
            发布
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
