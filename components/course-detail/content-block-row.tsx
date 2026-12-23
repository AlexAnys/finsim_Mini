"use client";

import { useState, type ReactNode } from "react";
import {
  MessageSquare,
  HelpCircle,
  FileText,
  BookOpen,
  ChevronDown,
  Paperclip,
  ExternalLink,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type ContentBlockRowKind =
  | "markdown"
  | "resource"
  | "simulation_config"
  | "quiz"
  | "subjective"
  | "custom";

const KIND_CONFIG: Record<
  ContentBlockRowKind,
  {
    label: string;
    icon: LucideIcon;
    tone: "ink" | "quiz" | "sim" | "subj" | "ochre";
  }
> = {
  markdown: { label: "讲义", icon: BookOpen, tone: "ink" },
  resource: { label: "资源", icon: Paperclip, tone: "ink" },
  simulation_config: { label: "模拟配置", icon: MessageSquare, tone: "sim" },
  quiz: { label: "测验", icon: HelpCircle, tone: "quiz" },
  subjective: { label: "主观题", icon: FileText, tone: "subj" },
  custom: { label: "其他", icon: ExternalLink, tone: "ochre" },
};

const TONE_SOFT: Record<string, string> = {
  ink: "bg-paper text-ink-4",
  quiz: "bg-quiz-soft text-quiz",
  sim: "bg-sim-soft text-sim",
  subj: "bg-subj-soft text-subj",
  ochre: "bg-ochre-soft text-ochre",
};

interface ContentBlockRowProps {
  kind: ContentBlockRowKind;
  title: string;
  meta?: string | null;
  /** 外部链接，新标签页打开 */
  href?: string;
  /** 讲义正文或资源说明，点开再看 */
  body?: string | null;
}

/** 讲义里最常用的两种写法：**加粗** 和 [文字](网址)；其他符号原样显示 */
function inlineText(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/).map((part, i) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
    if (bold) return <strong key={i}>{bold[1]}</strong>;
    if (link) return <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">{link[1]}</a>;
    return part;
  });
}

export function ContentBlockRow({ kind, title, meta, href, body }: ContentBlockRowProps) {
  const [open, setOpen] = useState(false);
  const cfg = KIND_CONFIG[kind];
  const Icon = cfg.icon;
  const row = "flex w-full items-center gap-2.5 px-3 py-2 text-left";
  const head = (
    <>
      <span
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-md",
          TONE_SOFT[cfg.tone],
        )}
      >
        <Icon className="size-3" />
      </span>
      <span className="min-w-0 flex-1 text-[12.5px] text-ink-2">{title}</span>
      {meta && <span className="shrink-0 text-[11px] text-ink-5">{meta}</span>}
    </>
  );
  const interactive = cn(row, "transition-colors hover:bg-surface-tint");

  return (
    <div className="overflow-hidden rounded-md border border-line-2 bg-surface">
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className={interactive}>
          {head}
          <ExternalLink className="size-3 shrink-0 text-ink-5" aria-label="在新标签页打开" />
        </a>
      ) : body ? (
        <button type="button" className={interactive} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {head}
          <ChevronDown className={cn("size-3.5 shrink-0 text-ink-5 transition-transform", open && "rotate-180")} />
        </button>
      ) : (
        <div className={row}>{head}</div>
      )}
      {body && (href || open) && (
        <div className="space-y-1 border-t border-line-2 px-3 py-2.5 text-[13px] leading-relaxed text-ink-3">
          {body.split(/\r?\n/).map((line, i) => {
            const heading = /^#{1,6}\s+(.*)$/.exec(line);
            const item = /^\s*[-*]\s+(.*)$/.exec(line);
            if (heading) return <p key={i} className="pt-1 font-semibold text-ink">{inlineText(heading[1])}</p>;
            if (item) return <p key={i} className="pl-3">· {inlineText(item[1])}</p>;
            return line.trim() ? <p key={i} className="whitespace-pre-wrap">{inlineText(line)}</p> : <div key={i} className="h-1.5" />;
          })}
        </div>
      )}
    </div>
  );
}
