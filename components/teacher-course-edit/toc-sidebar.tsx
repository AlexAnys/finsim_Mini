"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TocChapter } from "@/lib/utils/course-editor-transforms";

interface TocSidebarProps {
  chapters: TocChapter[];
  collapsedChapterIds: Set<string>;
  activeChapterId: string | null;
  activeSectionId: string | null;
  onToggleChapter: (chapterId: string) => void;
  onJumpChapter: (chapterId: string) => void;
  onJumpSection: (sectionId: string) => void;
}

export function TocSidebar({
  chapters,
  collapsedChapterIds,
  activeChapterId,
  activeSectionId,
  onToggleChapter,
  onJumpChapter,
  onJumpSection,
}: TocSidebarProps) {
  // 手机上目录排在内容前面，默认收起，不然要滑过整块目录才看到课程
  const [openOnPhone, setOpenOnPhone] = useState(false);
  return (
    <nav
      aria-label="课程目录"
      className="w-full self-start rounded-xl border border-line bg-surface p-3 xl:sticky xl:top-18 xl:max-h-[calc(100dvh-5rem)] xl:overflow-y-auto"
    >
      <div className="mb-2 hidden px-1 text-xs font-semibold uppercase tracking-[0.15em] text-ink-4 xl:block">
        课程目录
      </div>
      <button
        type="button"
        aria-expanded={openOnPhone}
        onClick={() => setOpenOnPhone(!openOnPhone)}
        className="flex w-full items-center justify-between px-1 py-1 text-[13px] font-semibold text-ink-2 xl:hidden any-pointer-coarse:min-h-9"
      >
        课程目录（{chapters.length} 章）
        <ChevronDown className={cn("size-4 transition-transform", !openOnPhone && "-rotate-90")} />
      </button>
      <div className={cn("mt-2 xl:mt-0 xl:block", !openOnPhone && "hidden")}>
      {chapters.length === 0 ? (
        <p className="px-1 py-4 text-[12px] text-ink-4">暂无章节</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {chapters.map((ch) => {
            const collapsed = collapsedChapterIds.has(ch.id);
            const isActiveChapter = activeChapterId === ch.id;
            return (
              <li key={ch.id}>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-label="展开/折叠章节"
                    onClick={() => onToggleChapter(ch.id)}
                    className="touch-target grid size-5 shrink-0 place-items-center rounded text-ink-4 transition-colors hover:bg-paper-alt hover:text-ink-3"
                  >
                    <ChevronDown
                      className={cn(
                        "size-3 transition-transform",
                        collapsed && "-rotate-90",
                      )}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => onJumpChapter(ch.id)}
                    className={cn(
                      "touch-target flex-1 truncate rounded px-1.5 py-1 text-left text-[12.5px] transition-colors",
                      isActiveChapter
                        ? "font-semibold text-brand"
                        : "text-ink-2 hover:bg-paper-alt",
                    )}
                  >
                    <span className="fs-num mr-1 text-ink-5">
                      {ch.order + 1}.
                    </span>
                    {ch.title || "未命名章节"}
                  </button>
                </div>
                {!collapsed && ch.sections.length > 0 && (
                  <ul className="ml-6 mt-0.5 flex flex-col gap-0.5 border-l border-line-2 pl-2">
                    {ch.sections.map((s) => {
                      const isActive = activeSectionId === s.id;
                      return (
                        <li key={s.id}>
                          <button
                            type="button"
                            onClick={() => onJumpSection(s.id)}
                            className={cn(
                              "touch-target flex w-full items-center gap-1 rounded px-1.5 py-[3px] text-left text-xs transition-colors",
                              isActive
                                ? "bg-brand-soft font-medium text-brand"
                                : "text-ink-3 hover:bg-paper-alt",
                            )}
                          >
                            <span className="truncate">
                              <span className="fs-num mr-1 text-ink-5">
                                {ch.order + 1}.{s.order + 1}
                              </span>
                              {s.title || "未命名小节"}
                            </span>
                            {s.taskCount > 0 && (
                              <span className="fs-num ml-auto text-xs text-ink-4">
                                {s.taskCount}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </nav>
  );
}
