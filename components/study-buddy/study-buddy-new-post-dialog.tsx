"use client";

// PR-STU-2 · 学生 /study-buddy 新问题弹窗
// - 复用现有 Dialog primitives（保留业务流不变）
// - 字段：关联任务 / 标题 / 问题详情 / 回答模式（Socratic / Direct）/ 匿名 toggle
// - 提交流程：调 POST /api/study-buddy/posts，taskId/taskInstanceId 来自学生显式选择的任务
//
// 视觉对照 mockup：白底卡 + 顶部标题 + 4 段 form 控件 + 底部主按钮
// 不引入新表单库 — 用 Input/Textarea/Select/Switch 与 grades 风格保持一致。

import { useMemo, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  DashboardTaskLite,
  StudyBuddyMode,
} from "@/lib/utils/study-buddy-transforms";

interface StudyBuddyNewPostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 表单 state */
  title: string;
  question: string;
  mode: StudyBuddyMode;
  anonymous: boolean;
  tasks: DashboardTaskLite[];
  selectedTaskInstanceId: string;
  isSubmitting: boolean;
  /** Unit 6: "通用提问 / 任务相关" segmented，受控 */
  isGeneralMode: boolean;
  selectedCourseId: string;
  /** 表单 setters */
  onTitleChange: (v: string) => void;
  onQuestionChange: (v: string) => void;
  onModeChange: (m: StudyBuddyMode) => void;
  onAnonymousChange: (v: boolean) => void;
  onSelectedTaskInstanceIdChange: (v: string) => void;
  onIsGeneralModeChange: (v: boolean) => void;
  onSelectedCourseIdChange: (v: string) => void;
  onSubmit: () => void;
}

const MODES: { key: StudyBuddyMode; label: string; desc: string }[] = [
  {
    key: "socratic",
    label: "引导式",
    desc: "AI 通过提问引导你自己发现答案",
  },
  {
    key: "direct",
    label: "直接回答",
    desc: "AI 给出清晰的分步答案",
  },
];

const ALL_COURSES = "__all_courses";
const ALL_CHAPTERS = "__all_chapters";

export function StudyBuddyNewPostDialog({
  open,
  onOpenChange,
  title,
  question,
  mode,
  anonymous,
  tasks,
  selectedTaskInstanceId,
  isSubmitting,
  isGeneralMode,
  selectedCourseId,
  onTitleChange,
  onQuestionChange,
  onModeChange,
  onAnonymousChange,
  onSelectedTaskInstanceIdChange,
  onIsGeneralModeChange,
  onSelectedCourseIdChange,
  onSubmit,
}: StudyBuddyNewPostDialogProps) {
  const [courseFilter, setCourseFilter] = useState(ALL_COURSES);
  const [chapterFilter, setChapterFilter] = useState(ALL_CHAPTERS);

  const courseOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of tasks) {
      const id = task.course?.id;
      if (!id) continue;
      map.set(id, task.course?.courseTitle || "未命名课程");
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [tasks]);

  const chapterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of tasks) {
      if (courseFilter !== ALL_COURSES && task.course?.id !== courseFilter) {
        continue;
      }
      const id = task.chapter?.id;
      if (!id) continue;
      map.set(id, task.chapter?.title || "未命名章节");
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [courseFilter, tasks]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (courseFilter !== ALL_COURSES && task.course?.id !== courseFilter) {
        return false;
      }
      if (chapterFilter !== ALL_CHAPTERS && task.chapter?.id !== chapterFilter) {
        return false;
      }
      return true;
    });
  }, [chapterFilter, courseFilter, tasks]);

  const selectedTaskStillVisible =
    selectedTaskInstanceId.length > 0 &&
    filteredTasks.some((task) => task.id === selectedTaskInstanceId);
  const taskSelectValue = selectedTaskStillVisible ? selectedTaskInstanceId : "";

  const canSubmit = isGeneralMode
    ? title.trim().length > 0 && question.trim().length > 0 && !isSubmitting
    : selectedTaskStillVisible &&
      title.trim().length > 0 &&
      question.trim().length > 0 &&
      !isSubmitting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-[17px] font-bold tracking-[-0.01em] text-ink">
            向学习伙伴提问
          </DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-4">
            描述清楚你的卡点，灵析会基于课程上下文提供学习引导。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          {/* Unit 6: segmented "通用提问 / 任务相关" */}
          <div className="grid grid-cols-2 gap-2 rounded-lg bg-paper-alt p-1">
            <button
              type="button"
              onClick={() => onIsGeneralModeChange(true)}
              aria-pressed={isGeneralMode}
              className={
                isGeneralMode
                  ? "touch-target rounded-md px-3 py-1.5 text-[12.5px] font-medium bg-brand text-brand-fg"
                  : "touch-target rounded-md px-3 py-1.5 text-[12.5px] font-medium text-ink-3 hover:bg-paper"
              }
            >
              通用提问
            </button>
            <button
              type="button"
              onClick={() => onIsGeneralModeChange(false)}
              aria-pressed={!isGeneralMode}
              className={
                !isGeneralMode
                  ? "touch-target rounded-md px-3 py-1.5 text-[12.5px] font-medium bg-brand text-brand-fg"
                  : "touch-target rounded-md px-3 py-1.5 text-[12.5px] font-medium text-ink-3 hover:bg-paper"
              }
            >
              任务相关
            </button>
          </div>

          {isGeneralMode && (
            <div className="space-y-1.5">
              <Label className="text-[12.5px] font-medium text-ink-2">
                关联课程（可选）
              </Label>
              <Select
                value={selectedCourseId || ALL_COURSES}
                onValueChange={(v) => onSelectedCourseIdChange(v === ALL_COURSES ? "" : v)}
                disabled={isSubmitting || courseOptions.length === 0}
              >
                <SelectTrigger className="h-9 w-full border-line bg-paper text-[13.5px]">
                  <SelectValue placeholder="选择课程（可不选）" />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-72">
                  <SelectItem value={ALL_COURSES}>不关联课程（全平台通用）</SelectItem>
                  {courseOptions.map((course) => (
                    <SelectItem key={course.id} value={course.id}>
                      {course.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs leading-relaxed text-ink-4">
                选了课程，老师可以在「学生提问」管理页看到这条提问；不选则仅你自己可见。
              </p>
            </div>
          )}

          {/* 关联任务（仅任务相关 mode 显示）*/}
          {!isGeneralMode && (
          <>
          <div className="space-y-1.5">
            <Label className="text-[12.5px] font-medium text-ink-2">
              课程与章节
            </Label>
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={courseFilter}
                onValueChange={(value) => {
                  setCourseFilter(value);
                  setChapterFilter(ALL_CHAPTERS);
                  onSelectedTaskInstanceIdChange("");
                }}
                disabled={isSubmitting || tasks.length === 0}
              >
                <SelectTrigger className="h-9 w-full border-line bg-paper text-[13.5px]">
                  <SelectValue placeholder="选择课程" />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-72">
                  <SelectItem value={ALL_COURSES}>全部课程</SelectItem>
                  {courseOptions.map((course) => (
                    <SelectItem key={course.id} value={course.id}>
                      {course.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={chapterFilter}
                onValueChange={(value) => {
                  setChapterFilter(value);
                  onSelectedTaskInstanceIdChange("");
                }}
                disabled={isSubmitting || tasks.length === 0}
              >
                <SelectTrigger className="h-9 w-full border-line bg-paper text-[13.5px]">
                  <SelectValue placeholder="选择章节" />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-72">
                  <SelectItem value={ALL_CHAPTERS}>全部章节</SelectItem>
                  {chapterOptions.map((chapter) => (
                    <SelectItem key={chapter.id} value={chapter.id}>
                      {chapter.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-[12.5px] font-medium text-ink-2">
              关联任务
            </Label>
            <Select
              value={taskSelectValue}
              onValueChange={onSelectedTaskInstanceIdChange}
              disabled={isSubmitting || filteredTasks.length === 0}
            >
              <SelectTrigger className="h-9 w-full border-line bg-paper text-[13.5px]">
                <SelectValue
                  placeholder={
                    filteredTasks.length > 0 ? "选择要关联的任务" : "当前筛选下暂无任务"
                  }
                />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-72">
                {filteredTasks.map((task) => {
                  const courseTitle = task.course?.courseTitle ?? "未关联课程";
                  const chapterTitle = task.chapter?.title ?? "未关联章节";
                  const sectionTitle = task.section?.title ?? "";
                  const taskTitle = task.taskName ?? task.title ?? "未命名任务";
                  return (
                    <SelectItem key={task.id} value={task.id}>
                      {courseTitle} · {chapterTitle}
                      {sectionTitle ? ` · ${sectionTitle}` : ""} · {taskTitle}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            <p className="text-xs leading-relaxed text-ink-4">
              学习伙伴会根据所选任务的课程上下文回答问题。
            </p>
          </div>
          </>
          )}

          {/* 标题 */}
          <div className="space-y-1.5">
            <Label className="text-[12.5px] font-medium text-ink-2">
              标题
            </Label>
            <Input
              value={title}
              onChange={(e) => onTitleChange(e.target.value)}
              placeholder="一句话描述你的问题"
              maxLength={120}
              className="text-[13.5px]"
            />
          </div>

          {/* 问题详情 */}
          <div className="space-y-1.5">
            <Label className="text-[12.5px] font-medium text-ink-2">
              问题详情
            </Label>
            <Textarea
              value={question}
              onChange={(e) => onQuestionChange(e.target.value)}
              placeholder="详细说明你的卡点、已有思路、希望 AI 帮忙的方向…"
              rows={5}
              className="text-[13.5px] leading-relaxed"
            />
          </div>

          {/* 回答模式 — segmented choice */}
          <div className="space-y-1.5">
            <Label className="text-[12.5px] font-medium text-ink-2">
              回答模式
            </Label>
            <div className="grid grid-cols-2 gap-2">
              {MODES.map((m) => {
                const active = mode === m.key;
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => onModeChange(m.key)}
                    aria-pressed={active}
                    className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? "border-brand bg-brand-soft"
                        : "border-line bg-paper hover:bg-paper-alt"
                    }`}
                  >
                    <div
                      className={`text-[13px] font-semibold ${
                        active ? "text-brand" : "text-ink-2"
                      }`}
                    >
                      {m.label}
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-ink-4">
                      {m.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 匿名 toggle */}
          <div className="flex items-center justify-between rounded-lg border border-line-2 bg-paper-alt px-3 py-2.5">
            <div>
              <div className="text-[12.5px] font-medium text-ink-2">
                匿名提问
              </div>
              <div className="text-xs text-ink-4">
                教师汇总不会显示你的姓名
              </div>
            </div>
            <Switch
              checked={anonymous}
              onCheckedChange={onAnonymousChange}
              aria-label="匿名提问"
            />
          </div>
        </div>

        <Button
          type="button"
          onClick={onSubmit}
          disabled={!canSubmit}
          className="mt-2 w-full gap-1.5 bg-brand text-brand-fg hover:bg-brand-lift"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              提交中…
            </>
          ) : (
            <>
              <Sparkles className="size-4" />
              发起对话
            </>
          )}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
