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
import { findLink } from "@/lib/utils/find-link";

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

function TextLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
      {children}
    </a>
  );
}

/** 直接写在字里的网址，学生也能点 */
function withLinks(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let rest = text;
  for (let link = findLink(rest); link; link = findLink(rest)) {
    parts.push(
      rest.slice(0, link.start),
      <TextLink key={parts.length} href={link.href}>{rest.slice(link.start, link.end)}</TextLink>,
    );
    rest = rest.slice(link.end);
  }
  return [...parts, rest];
}

/** 讲义里最常用的写法：**加粗**、[文字](网址) 和直接写的网址；其他符号原样显示 */
function inlineText(text: string): ReactNode[] {
  // 网址里可以有一层成对的括号：[课件](https://a.com/第三章(上).pdf)
  const marked = /(\*\*[^*]+\*\*|\[[^\][]+\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\))/i;
  // 按这两种写法切开，单数位是它们，双数位是普通的字
  return text.split(marked).map((part, i) => {
    if (i % 2 === 0) return withLinks(part);
    if (part.startsWith("**")) return <strong key={i}>{inlineText(part.slice(2, -2))}</strong>;
    const middle = part.indexOf("](");
    return <TextLink key={i} href={part.slice(middle + 2, -1)}>{part.slice(1, middle)}</TextLink>;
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
      <span className="min-w-0 flex-1 break-words text-[12.5px] text-ink-2">{title}</span>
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
        <div className="space-y-1 break-words border-t border-line-2 px-3 py-2.5 text-[13px] leading-relaxed text-ink-3">
          {body.split(/\r\n|[\n\r\u2028\u2029]/).map((line, i) => {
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
