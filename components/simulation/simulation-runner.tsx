"use client";

import { submissionRequestId, finishSubmissionRequest, peekSubmissionRequestId, submissionRefusal } from "@/lib/utils/submission-request";
import { tellTaskChanged, type SwitchToChangedTask } from "@/lib/utils/changed-task";

import { useState, useRef, useEffect, useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Loader2,
  RotateCcw,
  Check,
  ChevronRight,
  MessageSquare,
  MessageSquarePlus,
  Bot,
  Sparkles,
  Mic,
  Quote,
  MoreHorizontal,
  type LucideIcon,
} from "lucide-react";
import { openFeedback } from "@/lib/feedback/open";
import { normalizeReplyText } from "@/lib/simulation/reply-text";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";
import { RunnerTopbar } from "@/components/runner/runner-topbar";
import { SubmissionProcessingCard } from "@/components/runner/submission-processing-card";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  type MoodType,
  type TranscriptMessage,
  type SimulationEvaluation,
  type AssetAllocation,
} from "@/lib/types";

// PR-7C: snapshot of an allocation at a point in time
interface AllocationSnapshot {
  turn: number;
  ts: string;
  allocations: Array<{ label: string; value: number }>;
}
import { EvaluationView } from "./evaluation-view";
import { SubmitReviewView, type AcceptedEarlier } from "./submit-review-view";
import {
  describeAttempts,
  hasUnsettled,
  planSubmit,
  readSentSubmissions,
  removeSentSubmission,
  rowFingerprint,
  submissionFingerprint,
  submittedMessageCount,
  writeSentSubmission,
  type OwnSubmissionRow,
  type PendingSubmissions,
  type ReviewCheck,
  type SubmitPlan,
} from "@/lib/simulation/submit-review";
import { currentTabId, holdTabPresence, openTabIds, withHandInLock } from "@/lib/simulation/tab-presence";
import { draftableMessages, historyBeforeSending, restoredMessages, unansweredMessage } from "@/lib/simulation/draft-messages";
import { closingNote } from "@/lib/simulation/client-questions";
import { MAX_MESSAGE_CHARS, transcriptFull } from "@/lib/simulation/limits";
import { isSendKey } from "@/lib/utils/send-key";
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
import { StudyBuddyPanel } from "./study-buddy-panel";
import { SpendingCardPanel, MAX_CARD_SENDS } from "@/components/student-card/spending-card-panel";
import { useSpendingCardDraft } from "@/components/student-card/use-spending-card-draft";
import { useFeaturePaused, reportUsage } from "@/lib/hooks/use-feature";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { checkQuote, emptySpendingAnswer, emptySpendingItem, interviewTurns, SPENDING_QUOTE_MAX, spendingCardAnswerSchema, spendingLimits, spendingRangeIssue, type SpendingCardConfig } from "@/lib/student-card/spending";
import { errorText } from "@/lib/utils/error-text";

// ---------- Types ----------

interface ScoringCriterion {
  id: string;
  label: string;
  maxScore: number;
  description?: string;
}

interface AllocationSection {
  label: string;
  items: Array<{ label: string; defaultValue?: number }>;
}

interface SimulationTaskConfig {
  scenario: string;
  openingLine: string;
  scoringCriteria: ScoringCriterion[];
  allocationSections?: AllocationSection[];
  requirements?: string[];
  maxSubmissions?: number;
  /** 学生作答卡（试做功能 student_card）；没有就是原来的资产配置右栏 */
  studentCard?: SpendingCardConfig | null;
  /** 新教学模式（试做功能 teaching_mode）；任务没打开时为空，界面不变 */
  teaching?: { assessment: boolean; interviewer: boolean };
}

interface SimulationRunnerProps {
  taskConfig: SimulationTaskConfig;
  taskId: string;
  taskInstanceId: string;
  taskVersion?: number;
  taskName: string;
  /** 当前登录用户 ID — 用于把 localStorage draft key scope 到具体用户，避免同浏览器
   *  教师 preview → 学生切换时学生看到 / 提交教师测试内容（产生错误归因）。 */
  userId: string;
  evaluatorPersona?: string;
  strictnessLevel?: string;
  isPreview?: boolean;
  systemPrompt?: string;
  /** 本任务最多可交几次（null / 0 为不限）；交卷预览里显示，不改变计次规则 */
  attemptsAllowed?: number | null;
  /** 交卷时老师刚改过任务：由页面原地换成新的一版 */
  onTaskChanged?: SwitchToChangedTask;
}

/** 交卷预览在地址里的标记：浏览器「后退」回到对话页，而不是离开模拟 */
const REVIEW_PARAM = "step";
const REVIEW_VALUE = "review";
/** 浏览器历史里的标记：这一条预览是从对话页压进去的（刷新后还在），离开预览就退回那条对话页，不在历史里越堆越多 */
const REVIEW_STATE_KEY = "finsimSimReview";

/** 发给客户的一条：文字，加上客户自己收没收尾、是不是看了方案说的 */
function chatTurn({ role, text, end, handIn }: TranscriptMessage) {
  return { role, text, end, handIn };
}

function historyFlag(key: string): boolean {
  if (typeof window === "undefined") return false;
  const state = window.history.state as Record<string, unknown> | null;
  return state?.[key] === true;
}


type BrowserSpeechRecognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

// ---------- Helpers ----------

/** generateId() requires Secure Context (HTTPS) in Safari/Firefox.
 *  Fallback to crypto.getRandomValues() which works everywhere. */
function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Fix 3 · 解析单个 SSE 事件块（不含尾部空行）。
 *  格式约定: 一段连续 `event: <name>\ndata: <json>` 行，遇空行结束。 */
function parseSseEvent(raw: string): { event: string; data: Record<string, unknown> } | null {
  let event = "message";
  let dataStr = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataStr += (dataStr ? "\n" : "") + line.slice(5).trim();
  }
  if (!dataStr) return { event, data: {} };
  try {
    return { event, data: JSON.parse(dataStr) };
  } catch {
    return { event, data: { raw: dataStr } };
  }
}

// ---------- Constants ----------

// 8-band mood ramp (PR-7B: AI now returns 8 archetype labels via JSON).
// Order matches the bandIndex used by MOOD_COLORS — visual position == mood gravity.
const MOOD_BANDS: { key: MoodType; label: string; tone: "good" | "warn" | "bad" | "neutral" }[] = [
  { key: "HAPPY", label: "平静", tone: "good" },
  { key: "RELAXED", label: "放松", tone: "good" },
  { key: "EXCITED", label: "兴奋", tone: "good" },
  { key: "NEUTRAL", label: "犹豫", tone: "neutral" },
  { key: "SKEPTICAL", label: "怀疑", tone: "warn" },
  { key: "CONFUSED", label: "略焦虑", tone: "warn" },
  { key: "ANGRY", label: "焦虑", tone: "bad" },
  { key: "DISAPPOINTED", label: "失望", tone: "bad" },
];

const MOOD_COLORS: Record<MoodType, { bg: string; text: string; label: string; bandIndex: number; tone: "good" | "warn" | "bad" | "neutral" }> = {
  HAPPY: { bg: "bg-green-100", text: "text-green-700", label: "平静", bandIndex: 0, tone: "good" },
  RELAXED: { bg: "bg-green-100", text: "text-green-700", label: "放松", bandIndex: 1, tone: "good" },
  EXCITED: { bg: "bg-green-100", text: "text-green-800", label: "兴奋", bandIndex: 2, tone: "good" },
  NEUTRAL: { bg: "bg-slate-100", text: "text-slate-600", label: "犹豫", bandIndex: 3, tone: "neutral" },
  SKEPTICAL: { bg: "bg-yellow-100", text: "text-yellow-700", label: "怀疑", bandIndex: 4, tone: "warn" },
  CONFUSED: { bg: "bg-orange-100", text: "text-orange-700", label: "略焦虑", bandIndex: 5, tone: "warn" },
  ANGRY: { bg: "bg-red-100", text: "text-red-700", label: "焦虑", bandIndex: 6, tone: "bad" },
  DISAPPOINTED: { bg: "bg-red-100", text: "text-red-800", label: "失望", bandIndex: 7, tone: "bad" },
};

const DRAFT_KEY_PREFIX = "finsim_sim_draft_";

/** Bug fix · 数据隔离：localStorage key 必须包含 userId 和 preview/live 维度。
 *  历史版本只用 taskInstanceId，导致同浏览器先教师 preview 后学生登录会读到教师的
 *  测试 messages/snapshots/allocations，并可能被学生 submit 提交（错误归因）。 */
function buildDraftKey(userId: string, isPreview: boolean, taskInstanceId: string): string {
  return `${DRAFT_KEY_PREFIX}${userId}_${isPreview ? "preview" : "live"}_${taskInstanceId}`;
}

/**
 * 这台设备上有没有这个学生还没交的对话：说过话、提交过方案，或者上一次交卷还没核对出结果。
 * 只打开看过一眼也会存一份只有开场白的草稿，那种不算。
 */
export function hasSimulationDraft(userId: string, taskInstanceId: string): boolean {
  if (peekSubmissionRequestId(userId, taskInstanceId) || readSentSubmissions(userId, taskInstanceId).length > 0) return true;
  try {
    const saved = JSON.parse(localStorage.getItem(buildDraftKey(userId, false, taskInstanceId)) ?? "{}") as { messages?: Array<{ role?: string }>; snapshots?: unknown[] };
    return Boolean(saved.messages?.some((m) => m.role === "student") || saved.snapshots?.length);
  } catch {
    return false;
  }
}

const DONUT_COLORS = [
  "#3b5a8c",
  "#5b7b9c",
  "#8a9aae",
  "#a67e64",
  "#6d5a7a",
  "#5b4fb8",
];

// ---------- Component ----------

export function SimulationRunner({
  taskConfig,
  taskId,
  taskInstanceId,
  taskVersion,
  taskName,
  userId,
  evaluatorPersona,
  strictnessLevel,
  isPreview,
  systemPrompt,
  attemptsAllowed,
  onTaskChanged,
}: SimulationRunnerProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    scenario,
    openingLine,
    scoringCriteria,
    allocationSections,
    requirements,
    maxSubmissions = 3,
  } = taskConfig;

  // Chat state
  const [messages, setMessages] = useState<TranscriptMessage[]>(() => {
    if (typeof window === "undefined") return [];
    const saved = localStorage.getItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return restoredMessages<TranscriptMessage>(parsed.messages, openingLine);
      } catch {
        return [];
      }
    }
    return [];
  });
  const [restoredUnanswered] = useState(() => unansweredMessage(messages));
  const [inputValue, setInputValue] = useState(restoredUnanswered?.text ?? "");
  // 刷新后把没得到回复的那句放回输入框时，在输入框上方说明一声；发出下一条就收起
  const [restoredNote, setRestoredNote] = useState(restoredUnanswered !== null);
  const [isSending, setIsSending] = useState(false);
  // 手机端三 tab 切换（< md）：背景 / 对话 / 配置；桌面端 3 列同时显示
  const [mobileTab, setMobileTab] = useState<"info" | "chat" | "alloc">("chat");
  // 手机上学习伙伴从底栏「提问」打开，不再悬浮挡住底栏（审计 2-3）
  const [buddyOpen, setBuddyOpen] = useState(false);
  const [mood, setMood] = useState<MoodType>(() => {
    if (typeof window === "undefined") return "NEUTRAL";
    const saved = localStorage.getItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return parsed.mood || "NEUTRAL";
      } catch {
        return "NEUTRAL";
      }
    }
    return "NEUTRAL";
  });
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Allocation state
  const [allocations, setAllocations] = useState<AssetAllocation["sections"]>(() => {
    if (!allocationSections) return [];
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed.allocations) return parsed.allocations;
        } catch {
          // fall through
        }
      }
    }
    return allocationSections.map((s) => ({
      label: s.label,
      items: s.items.map((item) => ({
        label: item.label,
        value: item.defaultValue ?? 0,
      })),
    }));
  });
  // PR-FIX-3 C2: allocationSubmitCount 改为从 snapshots.length 派生
  // （之前刷新页面 setState(0) 重置但 snapshots 从 localStorage 恢复 → 可绕过 maxSubmissions 上限）。
  // PR-7C: per-student allocation snapshot history (persisted in localStorage,
  // submitted with the final Submission via assets.snapshots).
  const [snapshots, setSnapshots] = useState<AllocationSnapshot[]>(() => {
    if (typeof window === "undefined") return [];
    const saved = localStorage.getItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed.snapshots)) return parsed.snapshots;
      } catch {
        // fall through
      }
    }
    return [];
  });

  // Evaluation state
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<SimulationEvaluation | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // 交卷预览：点「交卷」先到预览页，确认后才正式提交一次；返回修改不丢内容、不消耗次数
  const reviewing = searchParams.get(REVIEW_PARAM) === REVIEW_VALUE;
  // 交卷请求发出到收到回执之间：对话、配置、卡片和重来都锁住（浏览器后退回对话页也一样），交上去的就是确认时那一版
  const editLocked = isSubmitting && !isPreview;
  const reviewPushedRef = useRef(false);
  const submitLockRef = useRef(false);
  // 交卷成功后不再写回草稿：之后才到的回复不会把已经交掉的草稿「复活」
  const submittedRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  // 没得到回复、已放回输入框的那句学生的话；「重来」之后不再认之前那轮
  const unansweredRef = useRef<string | null>(restoredUnanswered?.id ?? null);
  // 客户正在说、还没说完的那条：不存进草稿
  const streamingIdRef = useRef<string | null>(null);
  const roundRef = useRef(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reviewCheck, setReviewCheck] = useState<ReviewCheck>({ state: "checking" });
  const [recheckNonce, setRecheckNonce] = useState(0);
  // 上一次交上去的是之前那一版、之后又改过：告诉学生哪一版算数（不自动再交）
  const [acceptedEarlier, setAcceptedEarlier] = useState<AcceptedEarlier | null>(null);
  const focusAfterReviewRef = useRef<"chat" | "reply" | "alloc" | null>(null);
  const [redoConfirmOpen, setRedoConfirmOpen] = useState(false);

  // 学生作答卡：任务配置了卡片就显示；功能被紧急停用时收起（已填内容仍保留并随提交带上）
  const cardConfig = taskConfig.studentCard ?? null;
  const cardPaused = useFeaturePaused("student_card");
  // 新教学模式：考核时关学习伙伴；AI 访谈学生时不显示客户情绪和资产配置。紧急停用时回到原来的界面
  const teachingPaused = useFeaturePaused("teaching_mode");
  const teaching = teachingPaused === true ? undefined : taskConfig.teaching;
  const assessment = teaching?.assessment === true;
  const interviewer = teaching?.interviewer === true;
  // AI 访谈学生时不显示资产配置：学生看不到、改不了的配置不随评估和交卷带上
  const submitAssets = !interviewer && allocations.length > 0 ? { sections: allocations, snapshots } : undefined;
  const card = useSpendingCardDraft(cardConfig, `${buildDraftKey(userId, isPreview ?? false, taskInstanceId)}:card`);
  // 卡片发出后到客户回应前锁住卡片：客户的表态只对应发出去的那一版
  const [cardSending, setCardSending] = useState(false);
  const showCard = !!cardConfig && !!card.answer && cardPaused !== true;
  const cardClientName = cardConfig?.clientName || "客户";
  // 客户对卡片本身的回应不算访谈里的原话：卡片上实时显示的来源和交卷时的核对用同一口径，这些回应下面也不给「引用到卡片」
  const cardReplyIds = new Set(card.answer?.sends.flatMap((s) => (s.messageId ? [s.messageId] : [])) ?? []);
  const cardInterview = card.answer ? interviewTurns(messages, card.answer.sends) : messages;
  const cardQuoteMarks = card.answer ? card.answer.items.map((it) => checkQuote(it, cardInterview)) : [];
  // 客户消息下「引用到卡片」菜单里的选项：现有各项 + 新加一项
  const cardQuoteTargets = showCard
    ? card.answer!.items.map((it, i) => `${String(i + 1).padStart(2, "0")} ${it.category.trim() || "（还没写类别）"}`)
    : [];
  // 老师设了最多项数时，「新加一项」也按这个上限（和卡片面板的加项按钮一致）
  const cardMaxItems = cardConfig ? spendingLimits(cardConfig).max : 0;
  const cardCanAddItem = showCard && card.answer!.items.length < cardMaxItems;

  // 交上去的内容：只算有字的消息（回复还在路上时的空占位不算），预览页显示的和落库的是同一份
  const realMessages = messages.filter((m) => m.text.trim().length > 0);
  const submitCard = cardConfig && card.answer ? card.answer : undefined;
  function currentFingerprint() {
    return submissionFingerprint({ transcript: realMessages, assets: submitAssets, card: submitCard });
  }
  // 等回执期间读「此刻」的草稿（请求发出时的闭包是旧的）
  const latestFingerprintRef = useRef(currentFingerprint);
  useEffect(() => {
    latestFingerprintRef.current = currentFingerprint;
  });

  /**
   * 本机存着的草稿（同一账号的其他标签页共用这一份，可能写进了更新的补答）按交卷口径算指纹。
   * 读法和页面打开时恢复草稿一致；没有存草稿就是 null。
   */
  function persistedDraftFingerprint(): string | null {
    const key = buildDraftKey(userId, isPreview ?? false, taskInstanceId);
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const saved = JSON.parse(raw) as { messages?: unknown; allocations?: unknown; snapshots?: unknown };
      const msgs = Array.isArray(saved.messages) ? (saved.messages as TranscriptMessage[]) : [];
      const allocs = !allocationSections
        ? []
        : Array.isArray(saved.allocations)
          ? (saved.allocations as AssetAllocation["sections"])
          : allocationSections.map((sec) => ({ label: sec.label, items: sec.items.map((item) => ({ label: item.label, value: item.defaultValue ?? 0 })) }));
      const snaps = Array.isArray(saved.snapshots) ? (saved.snapshots as AllocationSnapshot[]) : [];
      let savedCard: unknown = undefined;
      if (cardConfig) {
        const cardRaw = localStorage.getItem(`${key}:card`);
        const parsed = cardRaw ? spendingCardAnswerSchema.safeParse(JSON.parse(cardRaw)) : null;
        savedCard = parsed?.success && parsed.data.items.length > 0 ? parsed.data : emptySpendingAnswer(cardConfig);
      }
      return submissionFingerprint({
        transcript: msgs.filter((m) => typeof m?.text === "string" && m.text.trim().length > 0),
        assets: !interviewer && allocs.length > 0 ? { sections: allocs, snapshots: snaps } : undefined,
        card: savedCard,
      });
    } catch {
      return null;
    }
  }

  function openingMessages(): TranscriptMessage[] {
    if (!openingLine) return [];
    return [{ id: generateId(), role: "ai", text: openingLine, timestamp: new Date().toISOString(), mood: "NEUTRAL" }];
  }

  // Auto-send opening line
  useEffect(() => {
    if (messages.length === 0 && openingLine) setMessages(openingMessages());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Save draft (PR-7C: now includes snapshots)
  const saveDraft = useCallback(
    (
      msgs: TranscriptMessage[],
      moodVal: MoodType,
      allocs: AssetAllocation["sections"],
      snaps: AllocationSnapshot[]
    ) => {
      if (typeof window === "undefined") return;
      localStorage.setItem(
        buildDraftKey(userId, isPreview ?? false, taskInstanceId),
        JSON.stringify({
          messages: msgs,
          mood: moodVal,
          allocations: allocs,
          snapshots: snaps,
        })
      );
    },
    [taskInstanceId, userId, isPreview]
  );

  useEffect(() => {
    if (submittedRef.current) return;
    saveDraft(draftableMessages(messages, streamingIdRef.current), mood, allocations, snapshots);
  }, [messages, mood, allocations, snapshots, saveDraft]);

  // PR-7B legacy fallback: still strip residual [MOOD: XXX] tag if a non-JSON
  // provider response slipped through (e.g. fallback path in chatReply). Modern
  // mood now arrives as a structured field from /api/ai/chat.
  // 与服务器签凭证用同一个函数，保证保存的文字和凭证一致。
  const stripLegacyMoodTag = normalizeReplyText;

  // Map AI's 8 Chinese mood labels → MoodType key. Defensive default = NEUTRAL.
  function moodKeyFromLabel(label?: string): MoodType {
    switch (label) {
      case "平静": return "HAPPY";
      case "放松": return "RELAXED";
      case "兴奋": return "EXCITED";
      case "犹豫": return "NEUTRAL";
      case "怀疑": return "SKEPTICAL";
      case "略焦虑": return "CONFUSED";
      case "焦虑": return "ANGRY";
      case "失望": return "DISAPPOINTED";
      default: return "NEUTRAL";
    }
  }

  // 对话到上限就别再发：再发一条，交卷时也收不下
  function warnTranscriptFull(history = messages, nextChars = 0): boolean {
    if (!transcriptFull(history, nextChars)) return false;
    toast.error("这次对话已经到上限了，请直接交卷");
    return true;
  }

  // 没得到回复的那句还留在对话里：改发配置或卡片时，客户会连它一起回，输入框里就不用再留一份
  function settleUnanswered() {
    const waiting = messages.at(-1);
    if (!waiting || waiting.id !== unansweredRef.current) return;
    unansweredRef.current = null;
    setRestoredNote(false);
    setInputValue((prev) => (prev.trim() === waiting.text.trim() ? "" : prev));
  }

  // Send message — Fix 3 · SSE 流式渲染
  async function handleSend() {
    const text = inputValue.trim();
    if (!text || isSending || editLocked) return;
    if (text.length > MAX_MESSAGE_CHARS) {
      toast.error(`一次最多发 ${MAX_MESSAGE_CHARS} 字，请分成几句发`);
      return;
    }
    const history = historyBeforeSending(messages, unansweredRef.current, text);
    if (warnTranscriptFull(history, text.length)) return;

    const studentMsg: TranscriptMessage = {
      id: generateId(),
      role: "student",
      text,
      timestamp: new Date().toISOString(),
    };

    const round = roundRef.current;
    unansweredRef.current = null;
    setRestoredNote(false);
    const updatedMessages = [...history, studentMsg];
    setMessages(updatedMessages);
    setInputValue("");
    setIsSending(true);

    // PR-7B B3: turn index of the last AI hint emitted, used to space hints ≥3 turns apart
    let lastHintTurn: number | undefined;
    let runningStudentTurns = 0;
    for (const m of messages) {
      if (m.role === "student") runningStudentTurns++;
      if (m.role === "ai" && m.hint) lastHintTurn = runningStudentTurns;
    }

    const objectives = scoringCriteria.map((c) => c.label);

    const aiMsgId = generateId();
    await streamChatTurn({
      body: {
        taskId,
        taskInstanceId,
        transcript: updatedMessages.map(chatTurn),
        scenario,
        openingLine,
        systemPrompt,
        lastHintTurn,
        objectives,
      },
      aiMsgId,
      onError: (msg) => {
        // 没等到回复：这句话留在对话里（刷新不丢、照样能交卷），同时放回输入框，点发送就是重发
        if (round === roundRef.current) {
          unansweredRef.current = studentMsg.id;
          setInputValue((prev) => (prev ? `${text}\n${prev}` : text));
        }
        toast.error(msg || "发送消息失败，请重试", { description: "你刚才写的话已放回输入框，点发送就能重试。" });
      },
    });
    setIsSending(false);
  }

  /**
   * Fix 3 · 流式 chat 渲染共享逻辑。POST /api/ai/chat 走 SSE，
   * 收到 chunk 立即往 ai message 上 append；meta 来了再补 mood / hint；
   * error / 超时 → toast 中文 + 把已 push 的占位消息 prune 掉。
   */
  async function streamChatTurn(args: {
    body: Record<string, unknown>;
    aiMsgId: string;
    onError: (msg: string) => void;
    onMeta?: (data: Record<string, unknown>) => void;
  }) {
    const { body, aiMsgId, onError, onMeta } = args;

    // 先 push 一条空的 ai 消息占位，stream chunk 进来再 setState 替换 text
    const placeholder: TranscriptMessage = {
      id: aiMsgId,
      role: "ai",
      text: "",
      timestamp: new Date().toISOString(),
      mood: "NEUTRAL",
      // 发文字的请求不带 messageType；带的就是在交配置或卡片
      handIn: body.messageType !== undefined || undefined,
    };
    streamingIdRef.current = aiMsgId;
    setMessages((prev) => [...prev, placeholder]);

    // 30 秒前端兜底超时（服务端也有 30s，但前端额外保险防 SSE 连接挂死）
    const abortCtl = new AbortController();
    const abortHandle = window.setTimeout(() => abortCtl.abort(), 35_000);

    let receivedAnyChunk = false;
    let accumulatedReply = "";

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(body),
        signal: abortCtl.signal,
      });

      if (!res.ok || !res.body) {
        // 非 200 时仍可能是 SSE 状态码？保守起见尝试当 JSON 解析
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message || "AI 回复失败");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // SSE 协议：事件以空行（\n\n）分隔；解析所有完整事件
        let sep: number;
        while ((sep = buffer.indexOf("\n\n")) >= 0) {
          const rawEvent = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const evt = parseSseEvent(rawEvent);
          if (!evt) continue;

          if (evt.event === "chunk") {
            const delta = typeof evt.data?.delta === "string" ? evt.data.delta : "";
            if (delta) {
              receivedAnyChunk = true;
              accumulatedReply += delta;
              const renderText = stripLegacyMoodTag(accumulatedReply);
              setMessages((prev) =>
                prev.map((m) => (m.id === aiMsgId ? { ...m, text: renderText } : m)),
              );
            }
          } else if (evt.event === "meta") {
            const moodObj = evt.data?.mood as
              | { score: number; key?: string; label?: string }
              | undefined;
            const newMood: MoodType = moodObj ? moodKeyFromLabel(moodObj.label) : "NEUTRAL";
            const newMoodScore =
              typeof moodObj?.score === "number" ? (moodObj.score as number) : undefined;
            const aiHint =
              typeof evt.data?.hint === "string" && evt.data.hint.trim().length > 0
                ? (evt.data.hint as string)
                : undefined;
            // 服务器对这条回复签的凭证，交卷时核对；带凭证时原样保存服务器给的文字（已处理过）
            const receipt = typeof evt.data?.receipt === "string" ? (evt.data.receipt as string) : undefined;
            const finalReplyText: string =
              typeof evt.data?.reply === "string" && evt.data.reply.length > 0
                ? receipt ? (evt.data.reply as string) : stripLegacyMoodTag(evt.data.reply as string)
                : stripLegacyMoodTag(accumulatedReply);
            streamingIdRef.current = null;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === aiMsgId
                  ? {
                      ...m,
                      text: finalReplyText,
                      mood: newMood,
                      moodScore: newMoodScore,
                      hint: aiHint,
                      receipt,
                      end: evt.data?.end === true || undefined,
                      objected: evt.data?.cardVerdict === "objection" || undefined,
                    }
                  : m,
              ),
            );
            setMood(newMood);
            if (onMeta) onMeta({ ...evt.data, reply: finalReplyText });
          } else if (evt.event === "error") {
            const msg =
              typeof evt.data?.message === "string"
                ? (evt.data.message as string)
                : "AI 回复失败";
            // 删占位消息
            setMessages((prev) => prev.filter((m) => m.id !== aiMsgId));
            onError(msg);
            return;
          } else if (evt.event === "done" && streamingIdRef.current !== aiMsgId) {
            return;
          }
        }
      }
      // 连接断在半路：半句话没有系统凭证，不能当成说完了
      if (streamingIdRef.current === aiMsgId) throw new Error("客户的话没有传完，请重试");
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      setMessages((prev) => prev.filter((m) => m.id !== aiMsgId && !(m.id === aiMsgId)));
      if (!receivedAnyChunk) {
        setMessages((prev) => prev.filter((m) => m.id !== aiMsgId));
      }
      onError(isAbort ? "AI 回复超时，请稍后再试" : errorText(err, "发送消息失败，请重试"));
    } finally {
      streamingIdRef.current = null;
      window.clearTimeout(abortHandle);
    }
  }

  // Handle allocation change
  function handleAllocationChange(sectionIdx: number, itemIdx: number, value: number) {
    if (editLocked) return;
    setAllocations((prev) => {
      const next = prev.map((s, si) => {
        if (si !== sectionIdx) return s;
        return {
          ...s,
          items: s.items.map((item, ii) =>
            ii === itemIdx ? { ...item, value } : item
          ),
        };
      });
      return next;
    });
  }

  // PR-SIM-3 D3: "提交给客户" — 把当前配置发给客户 AI 征求反馈。
  // 1. 100% 校验（与 PR-7C 一致）
  // 2. POST /api/ai/chat with messageType=config_submission + allocations 结构化输入
  // 3. 客户回复 push 到 messages（role=ai）+ 更新 mood
  // 4. snapshot 仍 push 到 snapshots[]（PR-7C 持久化兜底，教师 insights 用）
  // Fix 3 · 走流式 SSE（同 handleSend）
  async function handleSubmitAllocation() {
    if (isSending || editLocked || warnTranscriptFull()) return;
    for (const section of allocations) {
      const total = section.items.reduce((sum, item) => sum + item.value, 0);
      if (total !== 100) {
        toast.error(`"${section.label}" 总计必须为 100%，当前为 ${total}%`);
        return;
      }
    }
    const turn = messages.filter((m) => m.role === "student").length;
    const flat = allocations.flatMap((s) =>
      s.items.map((it) => ({ label: it.label, value: it.value }))
    );

    // PR-7B B3: 复用现有 hint 节流逻辑
    let lastHintTurn: number | undefined;
    let runningStudentTurns = 0;
    for (const m of messages) {
      if (m.role === "student") runningStudentTurns++;
      if (m.role === "ai" && m.hint) lastHintTurn = runningStudentTurns;
    }
    const objectives = scoringCriteria.map((c) => c.label);

    setIsSending(true);
    settleUnanswered();
    const loadingToastId = toast.loading("客户正在阅读你的配置...");
    let pushedSnapshot = false;
    const aiMsgId = generateId();
    await streamChatTurn({
      body: {
        taskId,
        taskInstanceId,
        transcript: messages.map(chatTurn),
        scenario,
        openingLine,
        systemPrompt,
        lastHintTurn,
        objectives,
        messageType: "config_submission",
        allocations: allocations.map((s) => ({
          label: s.label,
          items: s.items.map((it) => ({ label: it.label, value: it.value })),
        })),
      },
      aiMsgId,
      onError: (msg) => {
        toast.dismiss(loadingToastId);
        toast.error(msg || "提交失败，请重试");
      },
      onMeta: () => {
        if (pushedSnapshot) return;
        pushedSnapshot = true;
        // PR-7C: snapshot 仍持久化（兜底教师 insights / 评估时演变分析）
        setSnapshots((prev) => [
          ...prev,
          { turn, ts: new Date().toISOString(), allocations: flat },
        ]);
        toast.dismiss(loadingToastId);
        toast.success("客户已回应你的配置");
      },
    });
    setIsSending(false);
  }

  // Reset allocation to defaults (visual-only convenience; doesn't touch submit count)
  function handleResetAllocation() {
    if (!allocationSections || editLocked) return;
    setAllocations(
      allocationSections.map((s) => ({
        label: s.label,
        items: s.items.map((item) => ({
          label: item.label,
          value: item.defaultValue ?? 0,
        })),
      }))
    );
  }

  // 学生作答卡：点客户的话「引用到卡片」，选某一项或新加一项（slot 为 -1）
  function handleQuote(msg: TranscriptMessage, slot: number) {
    if (editLocked) return;
    if (cardSending) {
      toast.info(`等${cardClientName}看完卡片再改`);
      return;
    }
    // 原话格最多 500 字（和提交校验一致）；超长的话只引前 500 字，学生可再删改
    const quote = msg.text.slice(0, SPENDING_QUOTE_MAX);
    card.edit((prev) => {
      if (slot < 0) {
        if (prev.items.length >= cardMaxItems) return prev;
        return { ...prev, items: [...prev.items, { ...emptySpendingItem(), quote, quoteMessageId: msg.id }] };
      }
      return { ...prev, items: prev.items.map((it, i) => (i === slot ? { ...it, quote, quoteMessageId: msg.id } : it)) };
    });
    reportUsage("student_card", "quote", { targetType: "TaskInstance", targetId: taskInstanceId });
  }

  // 学生作答卡：把卡片发给客户确认，客户在对话里表态，表态记进「客户意见」
  async function handleSendCard() {
    const snapshot = card.answer;
    if (isSending || editLocked || !snapshot || warnTranscriptFull()) return;
    if (snapshot.sends.length >= MAX_CARD_SENDS) {
      toast.error(`最多发给${cardClientName} ${MAX_CARD_SENDS} 次`);
      return;
    }
    setIsSending(true);
    setCardSending(true);
    settleUnanswered();
    card.setAnswer((prev) => ({ ...prev, status: "pending" }));
    const loadingToastId = toast.loading(`${cardClientName}正在看你的卡片...`);
    const aiMsgId = generateId();
    await streamChatTurn({
      body: {
        taskId,
        taskInstanceId,
        transcript: messages.map((m) => ({ ...chatTurn(m), hint: m.hint })),
        scenario,
        openingLine,
        systemPrompt,
        objectives: scoringCriteria.map((c) => c.label),
        messageType: "card_submission",
        card: snapshot,
      },
      aiMsgId,
      onError: (msg) => {
        toast.dismiss(loadingToastId);
        toast.error(msg || "发送失败，请重试");
        card.setAnswer((prev) => ({ ...prev, status: snapshot.status }));
      },
      onMeta: (data) => {
        const verdict = data.cardVerdict === "confirmed" || data.cardVerdict === "objection" ? data.cardVerdict : undefined;
        const reply = typeof data.reply === "string" ? data.reply : "";
        card.setAnswer((prev) => ({
          ...prev,
          status: verdict ?? "pending",
          clientOpinion: reply || prev.clientOpinion,
          sends: [...prev.sends, { ts: new Date().toISOString(), messageId: aiMsgId, ...(verdict ? { verdict } : {}) }],
        }));
        toast.dismiss(loadingToastId);
        toast.success(`${cardClientName}已回应你的卡片`);
      },
    });
    setCardSending(false);
    setIsSending(false);
  }

  function reviewUrl(on: boolean) {
    const params = new URLSearchParams(searchParams.toString());
    if (on) params.set(REVIEW_PARAM, REVIEW_VALUE);
    else params.delete(REVIEW_PARAM);
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  }

  // 点「交卷」：先到交卷预览页，这一步不发任何提交请求
  function handleOpenReview() {
    if (realMessages.filter((m) => m.role === "student").length === 0) {
      toast.error("请先进行对话后再交卷");
      return;
    }
    if (isSending) {
      toast.info("等对方回复完再交卷");
      return;
    }
    setSubmitError(null);
    setReviewCheck({ state: "checking" });
    window.history.pushState({ [REVIEW_STATE_KEY]: true }, "", reviewUrl(true));
    reviewPushedRef.current = true;
  }

  // 离开预览页：预览是从对话页压进来的（这次压的，或刷新前压的）就退回那条对话页，预览页不在历史里越堆越多；
  // 直接打开的预览链接后面没有对话页，就原地换成对话页。已经不在预览页（交卷途中用浏览器退回了对话页）就不动历史
  function popReviewEntry() {
    const pushed = reviewPushedRef.current || historyFlag(REVIEW_STATE_KEY);
    reviewPushedRef.current = false;
    if (new URLSearchParams(window.location.search).get(REVIEW_PARAM) !== REVIEW_VALUE) return;
    if (pushed) {
      window.history.back();
      return;
    }
    window.history.replaceState(null, "", reviewUrl(false));
  }

  // 返回修改 / 去回复 / 调整：回到对话页，草稿和输入框里的字原样保留
  function leaveReview(target: "chat" | "reply" | "alloc") {
    setMobileTab(target === "alloc" ? "alloc" : "chat");
    focusAfterReviewRef.current = target;
    popReviewEntry();
  }

  // 「返回任务」：退回进模拟之前的页面（离开预览时已经退掉了预览那条历史）；直接打开、没有站内的上一页，就去任务中心
  function goBackToTasks() {
    const steps = 1;
    // 浏览器支持 Navigation API 时，它只列出本站连续的历史：不够退就直接去任务中心，不会退到别的网站或空白页
    const nav = (window as unknown as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
    if (nav?.currentEntry && nav.currentEntry.index >= 0) {
      if (nav.currentEntry.index - steps >= 0) window.history.go(-steps);
      else router.replace("/tasks");
      return;
    }
    const before = window.location.href;
    let moved = false;
    const onPop = () => {
      moved = true;
    };
    window.addEventListener("popstate", onPop, { once: true });
    window.history.go(-steps);
    window.setTimeout(() => {
      window.removeEventListener("popstate", onPop);
      if (!moved && window.location.href === before) router.replace("/tasks");
    }, 500);
  }

  async function fetchOwnSubmissions(): Promise<{ total: number; items: OwnSubmissionRow[] } | null> {
    try {
      const res = await fetch(`/api/submissions?taskInstanceId=${encodeURIComponent(taskInstanceId)}&pageSize=100`, { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || typeof json.data?.total !== "number" || !Array.isArray(json.data.items)) return null;
      return { total: json.data.total, items: json.data.items as OwnSubmissionRow[] };
    } catch {
      return null;
    }
  }

  function latestOf(items: OwnSubmissionRow[]) {
    const row = items[0];
    return row?.submittedAt ? { submittedAt: row.submittedAt, messageCount: submittedMessageCount(row) } : null;
  }

  // 这个标签页的编号，以及「这个标签页开着」的锁（别的标签页靠它分清哪些记录的主人还开着）
  const tabRef = useRef<Promise<string> | null>(null);
  useEffect(() => {
    if (isPreview) return;
    let release!: () => void;
    const until = new Promise<void>((resolve) => (release = resolve));
    const stop = new AbortController();
    tabRef.current = holdTabPresence(taskInstanceId, until, stop.signal);
    return () => {
      stop.abort();
      release();
    };
  }, [taskInstanceId, isPreview]);
  function thisTab(): Promise<string> {
    return tabRef.current ?? Promise.resolve(currentTabId());
  }

  /**
   * 本机的待核对情况：自己的记录、已关掉标签页留下的记录、还开着的别的标签页的记录、旧版页面留下的编号。
   * 在请求服务器之前读一次，之后核对和交卷只用这一份，不在等待回应后再读共用的本机存储。
   */
  async function readPending(): Promise<PendingSubmissions & { tab: string }> {
    const tab = await thisTab();
    const open = await openTabIds(taskInstanceId);
    const records = readSentSubmissions(userId, taskInstanceId);
    return {
      tab,
      mine: records.find((r) => r.tab === tab)?.sent ?? null,
      // 查不到哪些标签页开着（浏览器不支持）时，别的标签页留下的记录都当作已关掉
      orphans: records.filter((r) => r.tab !== tab && !open?.has(r.tab)),
      others: records.filter((r) => r.tab !== tab && !!open?.has(r.tab)).map((r) => r.sent),
      legacyRequestId: peekSubmissionRequestId(userId, taskInstanceId),
    };
  }

  // 作废一个提交编号：只清这个标签页自己的记录、已关掉标签页留下的同一编号记录、还是这个编号的旧版编号。
  // 别的还开着的标签页的编号和记录不动（它们的回执也可能丢了，要靠这些记录不多算地找回）
  function retireRequest(requestId: string, tab: string, orphanTabs: readonly string[] = []) {
    removeSentSubmission(userId, taskInstanceId, tab, requestId);
    for (const t of orphanTabs) removeSentSubmission(userId, taskInstanceId, t, requestId);
    if (peekSubmissionRequestId(userId, taskInstanceId) === requestId) finishSubmissionRequest(userId, taskInstanceId);
  }

  function applyRetire(plan: SubmitPlan, pending: PendingSubmissions & { tab: string }) {
    for (const id of plan.retire) {
      retireRequest(id, pending.tab, pending.orphans.filter((o) => o.sent.requestId === id).map((o) => o.tab));
    }
  }

  // 服务器按 requestId 收到的是之前那一版：那一版算数；改过的内容留在草稿里，这个编号作废，要交得学生自己再确认一次
  function acceptEarlierVersion(result: AcceptedEarlier, requestId: string, tab: string) {
    retireRequest(requestId, tab);
    setAcceptedEarlier({
      submittedAt: result.submittedAt,
      messageCount: result.messageCount,
      ...(result.unverified ? { unverified: true } : {}),
    });
  }

  // 进预览页（点交卷、浏览器前进、刷新都算）：读一次自己的提交，不消耗次数；核对上一次没收到回执的交卷
  useEffect(() => {
    if (!reviewing || isPreview || submittedRef.current) return;
    let cancelled = false;
    void (async () => {
      setReviewCheck({ state: "checking" });
      // 先定下本机的待核对情况，再去读服务器；等回应期间别的标签页清掉或改写记录，都不改这次的判断
      const pending = await readPending();
      if (cancelled) return;
      const fingerprint = currentFingerprint();
      const own = await fetchOwnSubmissions();
      if (cancelled) return;
      if (!own) {
        setReviewCheck({ state: "unavailable" });
        return;
      }
      const plan = planSubmit({ fingerprint, pending, submissions: own.items, now: Date.now() });
      applyRetire(plan, pending);
      if (plan.earlier) setAcceptedEarlier(plan.earlier);
      const action = plan.action;
      if (action.kind === "recover") {
        // 这一版服务器已经按这个编号收下了，只是回执没到：用这个编号取回原回执，不算新的一次
        setReviewCheck({ state: "recovering" });
        void submitDraft({
          recovering: true,
          target: {
            requestId: action.requestId,
            verifyServerContent: false,
            adopt: pending.orphans.filter((o) => o.sent.requestId === action.requestId).map((o) => o.tab),
          },
        });
        return;
      }
      if (action.kind === "in_flight" || action.kind === "elsewhere") {
        setReviewCheck({ state: action.kind });
        return;
      }
      if (action.kind === "already") {
        // 服务器上已有同一版：确认只会取回那份回执
        setReviewCheck({ state: "accepted" });
        return;
      }
      setReviewCheck({ state: "ready", used: own.total, latest: latestOf(own.items) });
    })();
    return () => {
      cancelled = true;
    };
    // 只在进预览页和学生点「重新核对」时读服务器；内容变化由确认时再核对一次兜住
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewing, isPreview, recheckNonce]);

  // 从预览页回到对话页后：去回复就把光标放进输入框，调整就停在配置/卡片上
  useEffect(() => {
    if (reviewing) return;
    const target = focusAfterReviewRef.current;
    if (!target) return;
    focusAfterReviewRef.current = null;
    const frame = requestAnimationFrame(() => {
      if (target === "reply") composerRef.current?.focus();
      messagesEndRef.current?.scrollIntoView({ block: "end" });
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewing]);

  // 预览页「确认交卷」：唯一发起正式提交的地方。连点只算一次，失败草稿不动、留在预览页可重试
  async function handleConfirmSubmit() {
    if (submitLockRef.current) return;
    if (isSending) {
      // 回复还在路上：交上去的会和预览页看到的不一致
      toast.info(`${interviewer ? "访谈者" : "客户"}还在回复，等回复完成再交卷`);
      return;
    }
    if (realMessages.filter((m) => m.role === "student").length === 0) {
      toast.error("请先进行对话后再交卷");
      return;
    }

    if (isPreview) {
      submitLockRef.current = true;
      setSubmitError(null);
      // Preview mode: teacher needs instant evaluation feedback
      setIsEvaluating(true);
      try {
        const res = await fetch("/api/ai/evaluate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taskId,
            taskInstanceId,
            taskName,
            requirements: requirements?.join("\n"),
            scenario,
            evaluatorPersona,
            strictnessLevel: strictnessLevel || "MODERATE",
            transcript: realMessages.map(m => ({ role: m.role, text: m.text })),
            rubric: scoringCriteria.map(c => ({
              id: c.id, name: c.label, description: c.description ?? undefined, maxPoints: c.maxScore,
            })),
            assets: submitAssets,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          throw new Error(errData?.error?.message || "评估失败");
        }
        const data = await res.json();
        popReviewEntry();
        setEvaluation(data.data || data);
      } catch (err) {
        const msg = errorText(err, "评估失败，请重试");
        setSubmitError(msg);
        toast.error(msg);
      } finally {
        setIsEvaluating(false);
        submitLockRef.current = false;
      }
      return;
    }

    await submitDraft();
  }

  /**
   * 学生正式交卷（后台异步批改）。交卷前先定下这次用哪个提交编号、交的是哪一版，之后一路只用它：
   * 回执丢了再交，同一版只会取回原回执；改过之后再交，先核对上一次有没有落库，不拿旧编号交新内容；
   * 同一账号另一个还开着的标签页的编号不用、记录不清；服务器上已有同一版就不再多算一次。
   * 收到回执时只认服务器收下的那一版：和此刻的草稿对不上（或核对不了）就不清草稿，告诉学生哪一版算数。
   * target：进预览页自动核对时已经定好的编号（找回原回执用），这时不再重新判断。
   */
  async function submitDraft(
    opts: { recovering?: boolean; target?: { requestId: string; verifyServerContent: boolean; adopt: string[] } } = {},
  ) {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const fingerprint = currentFingerprint();
      const sentMessageCount = realMessages.length;
      const tab = await thisTab();
      type Target = { requestId: string; verifyServerContent: boolean; adopt: string[] };
      // 记下这次用的编号和这一版：回执丢了、刷新了都还在；接手已关掉的标签页留下的同一编号时，记录归到这个标签页
      const record = (t: Target): Target => {
        writeSentSubmission(userId, taskInstanceId, tab, {
          requestId: t.requestId,
          fingerprint,
          messageCount: sentMessageCount,
          sentAt: Date.now(),
          ...(t.verifyServerContent ? { verifyServerContent: true } : {}),
        });
        for (const o of t.adopt) removeSentSubmission(userId, taskInstanceId, o, t.requestId);
        return t;
      };
      let target: Target | null;
      if (opts.target) {
        target = record(opts.target);
      } else {
        // 学生确认交卷：同一账号各标签页排队做这一步判断，定下编号并记下后才放行下一个标签页（请求在锁外发）。
        // 本机的待核对情况在请求服务器之前读好；等回应期间别的标签页找回、清掉或改写了记录，都不改这次用的编号
        target = await withHandInLock(taskInstanceId, async (): Promise<Target | null> => {
          const pending = await readPending();
          if (pending.mine && !pending.mine.verifyServerContent && pending.mine.fingerprint === fingerprint) {
            // 这一版用这个编号发过、回执没到：原编号再发，服务器只认一份
            return record({ requestId: pending.mine.requestId, verifyServerContent: false, adopt: [] });
          }
          const own = await fetchOwnSubmissions();
          if (!own) {
            // 核对不了：有没核对清楚的待交记录就不交，编号和记录都留着，稍后再点仍按原编号核对
            if (hasUnsettled(pending, fingerprint)) throw new Error("暂时核对不了上一次交卷，请稍后再试");
            return record({ requestId: crypto.randomUUID(), verifyServerContent: false, adopt: [] });
          }
          const plan = planSubmit({ fingerprint, pending, submissions: own.items, now: Date.now() });
          applyRetire(plan, pending);
          if (plan.earlier) setAcceptedEarlier(plan.earlier);
          const action = plan.action;
          if (action.kind === "in_flight" || action.kind === "elsewhere") {
            setReviewCheck({ state: action.kind });
            return null;
          }
          if (action.kind === "new") {
            if (plan.earlier) {
              // 服务器收下的是之前那一版：先告诉学生，要交现在这版得再确认一次（算新的一次）
              setReviewCheck({ state: "ready", used: own.total, latest: latestOf(own.items) });
              return null;
            }
            // 只有学生确认交和服务器上不同的一版时才新建编号（算新的一次）
            return record({ requestId: crypto.randomUUID(), verifyServerContent: false, adopt: [] });
          }
          return record({
            requestId: action.requestId,
            verifyServerContent: action.kind === "resend" && action.verifyServerContent,
            adopt: pending.orphans.filter((o) => o.sent.requestId === action.requestId).map((o) => o.tab),
          });
        });
        if (!target) return;
      }
      const requestId = target.requestId;
      const verifyAfterReceipt = target.verifyServerContent;
      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskType: "simulation",
          taskId,
          taskInstanceId,
          requestId,
          taskVersion,
          transcript: realMessages,
          assets: submitAssets,
          studentCard: submitCard,
        }),
      });
      if (!res.ok) {
        const refusal = await res.json().catch(() => null);
        // 任务改过而被拒的，服务器肯定没有收下：编号作废，学生回去改几句再交，不用等「上一次交卷还在确认中」
        if (refusal?.error?.code === "TASK_VERSION_CHANGED") retireRequest(requestId, tab);
        if (await onTaskChanged?.(refusal)) {
          tellTaskChanged();
          return;
        }
        throw submissionRefusal(refusal, () => retireRequest(requestId, tab));
      }
      const data = await res.json();
      const receiptAt = typeof data.data?.submittedAt === "string" ? data.data.submittedAt : new Date().toISOString();

      // 服务器收下的是哪一版：旧编号要拿服务器上的内容核对；正常情况就是发出去的这一版
      let accepted: AcceptedEarlier = { submittedAt: receiptAt, messageCount: sentMessageCount };
      let acceptedMatchesSent = true;
      if (verifyAfterReceipt) {
        const own = await fetchOwnSubmissions();
        const row = own?.items.find((it) => it.requestId === requestId) ?? null;
        const serverFingerprint = row ? rowFingerprint(row) : null;
        if (serverFingerprint === null) {
          // 核对不了：草稿、提交编号和「待核对」记录都留着，「重新核对」或再点确认时先核对（沿用同一编号，不会多算）。
          // 自动找回也到此为止，不再停在「正在找回」；次数这次没读到
          setAcceptedEarlier({ submittedAt: row?.submittedAt ?? receiptAt, messageCount: null, unverified: true });
          setReviewCheck({ state: "unavailable" });
          toast.info("服务器收下了一份提交（算 1 次），但暂时核对不了是不是现在这一版，现在的内容留在草稿里");
          return;
        }
        if (serverFingerprint !== fingerprint) {
          acceptedMatchesSent = false;
          accepted = { submittedAt: row?.submittedAt ?? receiptAt, messageCount: submittedMessageCount(row) };
        }
      }
      // 回执到之前草稿又变了（理论上已锁住，兜底）：收下的那一版算数，之后的内容不能丢
      const draftUnchanged = latestFingerprintRef.current() === fingerprint;
      if (!acceptedMatchesSent || !draftUnchanged) {
        acceptEarlierVersion(accepted, requestId, tab);
        setRecheckNonce((n) => n + 1);
        toast.info(`服务器收下的是${accepted.messageCount != null ? ` ${accepted.messageCount} 条消息的` : "之前的"}那一版（算 1 次），之后的内容还在草稿里`);
        return;
      }

      submittedRef.current = true;
      // 本机存着的草稿可能已被同一账号的另一个标签页改成更新的版本：和交上去的这一版对得上才清，对不上就留着（不自动再交）
      const persisted = persistedDraftFingerprint();
      const newerDraftElsewhere = persisted !== null && persisted !== fingerprint;
      if (!newerDraftElsewhere) {
        localStorage.removeItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
        card.clear();
      }
      // 提交编号和版本记录也一样：只清这个标签页这次请求的（和还是这个编号的旧版编号），别的标签页的不动
      retireRequest(requestId, tab);
      // PR-SIM-1c · D1 防作弊：不再立即 router.back()，展示「已提交，等待成绩公布」页面让学生看到状态确认
      popReviewEntry();
      setSubmitted(true);
      toast.success(opts.recovering ? "已找回刚才的交卷回执，没有多算次数" : "提交成功，等待成绩公布");
      if (newerDraftElsewhere) toast.info("另一个页面里改过的内容没有交，还留在草稿里");
    } catch (err) {
      // 失败不清草稿：本机草稿、提交编号和这一版的指纹都保留，再交同一版只会取回原回执
      const msg =
        err instanceof TypeError
          ? "网络中断，没收到服务器回执"
          : errorText(err, "提交失败，请重试");
      setSubmitError(msg);
      if (opts.recovering) setReviewCheck({ state: "accepted" });
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
      submitLockRef.current = false;
    }
  }

  // Submit result
  async function handleSubmit() {
    if (!evaluation) return;
    if (isPreview) {
      toast.info("预览模式下不可提交");
      return;
    }
    setIsSubmitting(true);

    try {
      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskType: "simulation",
          taskId,
          taskInstanceId,
          requestId: submissionRequestId(userId, taskInstanceId),
          taskVersion,
          transcript: realMessages,
          assets: submitAssets,
          studentCard: submitCard,
          evaluation,
        }),
      });

      if (!res.ok) throw submissionRefusal(await res.json().catch(() => null), () => finishSubmissionRequest(userId, taskInstanceId));

      finishSubmissionRequest(userId, taskInstanceId);
      setSubmitted(true);
      localStorage.removeItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
      card.clear();
      toast.success("提交成功，等待成绩公布");
    } catch (err) {
      toast.error(errorText(err, "提交失败，请重试"));
    } finally {
      setIsSubmitting(false);
    }
  }

  // Redo
  function handleRedo() {
    if (editLocked) return;
    submittedRef.current = false;
    roundRef.current++;
    unansweredRef.current = null;
    setRestoredNote(false);
    setInputValue("");
    setMessages(openingMessages());
    setEvaluation(null);
    setSubmitted(false);
    setMood("NEUTRAL");
    setAllocations(
      allocationSections?.map((s) => ({
        label: s.label,
        items: s.items.map((item) => ({
          label: item.label,
          value: item.defaultValue ?? 0,
        })),
      })) ?? []
    );
    // PR-FIX-3 C2: setSnapshots([]) 间接重置计数（snapshots.length=0）
    setSnapshots([]);
    card.reset();
    localStorage.removeItem(buildDraftKey(userId, isPreview ?? false, taskInstanceId));
  }

  function handleClose() {
    goBackToTasks();
  }

  const moodInfo = MOOD_COLORS[mood];
  const turns = realMessages.filter((m) => m.role === "student").length;

  // ---- Student-mode submitted view (PR-SIM-1c · D1 防作弊) ----
  // 学生提交对话后展示静态的「已提交，等待成绩公布」页面，不立即返回；
  // 不显示评估细节（评估在后台异步进行，且公布由教师控制）。
  if (submitted && !isPreview && !evaluation) {
    return (
      <SimulationSubmittedView
        taskName={taskName}
        onBack={goBackToTasks}
        onViewGrades={() => router.push("/grades")}
      />
    );
  }

  // ---- Evaluation view ----
  if (evaluation) {
    return (
      <>
        <EvaluationView
          evaluation={evaluation}
          allocations={allocations}
          messages={messages}
          scoringCriteria={scoringCriteria}
          onSubmit={handleSubmit}
          onRedo={handleRedo}
          onClose={handleClose}
          isSubmitting={isSubmitting}
          submitted={submitted}
          isPreview={isPreview}
          studentCard={isPreview && cardConfig && card.answer ? { config: cardConfig, answer: card.answer } : undefined}
        />
        {!assessment && <StudyBuddyPanel taskId={taskId} taskInstanceId={taskInstanceId} preview={isPreview} />}
      </>
    );
  }

  // 交卷预览要显示的作答卡/配置：和对话页右栏同一口径（卡片暂停时显示资产配置，AI 访谈学生时都不显示）
  const reviewCard = showCard
    ? {
        answer: card.answer!,
        clientName: cardClientName,
        maxSends: MAX_CARD_SENDS,
        issue: spendingRangeIssue(cardConfig!, card.answer),
      }
    : null;
  const reviewAllocations = !showCard && !interviewer ? allocations : [];

  // 「更多」：重来不常用、会清空草稿，收进这里并单独确认（对话页和交卷预览页共用）
  const moreMenu = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="更多操作"
          className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[12px] font-semibold transition hover:opacity-90"
          style={{ background: "transparent", color: "rgba(255,255,255,0.85)", border: "1px solid rgba(255,255,255,0.2)" }}
        >
          <MoreHorizontal size={13} />
          <span className="hidden sm:inline">更多</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px]">
        <DropdownMenuItem disabled={editLocked} onSelect={() => setRedoConfirmOpen(true)}>
          <RotateCcw className="size-3.5" />
          重来…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const feedbackEntry = (className?: string) => <TopbarEntry icon={MessageSquarePlus} label="反馈" onClick={openFeedback} data-feedback-entry="" className={className} />;

  // ---- Main simulation view（交卷预览时隐藏但不卸载：输入框、滚动位置、录音状态都保留） ----
  return (
    <>
    <div
      className={`${reviewing ? "hidden" : "flex"} h-screen flex-col`}
      style={{ background: "var(--fs-bg)" }}
      aria-hidden={reviewing || undefined}
    >
      {/* Top bar */}
      <RunnerTopbar
        onBack={goBackToTasks}
        title={taskName}
        subtitle={isPreview ? "模拟对话 · 预览模式" : teaching ? (assessment ? "模拟对话 · 考核" : "模拟对话 · 练习") : "模拟对话"}
        metaSlots={
          <>
            {interviewer ? <span className="text-[11.5px] text-white/80">AI 访谈</span> : <MoodMeter activeIndex={moodInfo.bandIndex} label={moodInfo.label} tone={moodInfo.tone} />}
            <div
              className="flex items-center gap-3 pl-3 text-[11.5px] text-white/80"
              style={{ borderLeft: "1px solid rgba(255,255,255,0.15)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <MessageSquare size={11} />
                <b className="fs-num text-white">{turns}</b>
                <span className="text-white/60">轮</span>
              </span>
            </div>
          </>
        }
        menu={
          <>
            {!assessment && <TopbarEntry icon={Bot} label="学习伙伴" onClick={() => setBuddyOpen(!buddyOpen)} aria-expanded={buddyOpen} />}
            {feedbackEntry()}
            {moreMenu}
          </>
        }
        actions={[
          {
            label: "交卷",
            onClick: handleOpenReview,
            icon: Check,
            variant: "primary",
            disabled: turns === 0 || isSending || editLocked,
          },
        ]}
      />

      {editLocked && (
        <div
          role="status"
          data-testid="sim-submit-lock"
          className="shrink-0 border-b border-line bg-warn-soft px-4 py-2 text-center text-[12.5px] font-medium text-ink-2"
        >
          正在交卷，收到回执前对话、配置和卡片都不能改
        </div>
      )}

      {/* 3-column body — 1024px 起 3 列；手机和平板 (<lg) 只显示当前 mobileTab：平板上三列会把中间的对话挤到不足 200px */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left rail · lg+ 280px；窄屏非 info tab 时隐藏 */}
        <SimLeftRail
          scenario={scenario}
          requirements={requirements}
          scoringCriteria={scoringCriteria}
          className={mobileTab === "info" ? "flex" : "hidden lg:flex"}
        />

        {/* Center · chat — 始终保持挂载防止输入丢失；非 chat tab 时窄屏隐藏 */}
        <SimChat
          messages={messages}
          isSending={isSending}
          inputValue={inputValue}
          setInputValue={setInputValue}
          onSend={handleSend}
          disabled={!!evaluation || editLocked}
          messagesEndRef={messagesEndRef}
          scenario={scenario}
          interviewer={interviewer}
          className={mobileTab === "chat" ? "flex" : "hidden lg:flex"}
          quoteTargets={cardQuoteTargets}
          quoteCanAdd={cardCanAddItem}
          quoteExclude={cardReplyIds}
          onQuote={showCard ? handleQuote : undefined}
          composerRef={composerRef}
          note={
            restoredNote
              ? "上一句还没得到客户的回复，已放回下面，点发送就是重发。"
              : closingNote(messages)
          }
        />

        {/* Right · alloc · lg+ 320px；窄屏非 alloc tab 时隐藏。任务配了作答卡时换成卡片 */}
        {showCard ? (
          <SpendingCardPanel
            config={cardConfig!}
            answer={card.answer!}
            quoteMarks={cardQuoteMarks}
            disabled={!!evaluation || cardSending || editLocked}
            sending={isSending}
            onEdit={card.edit}
            onSend={handleSendCard}
            className={mobileTab === "alloc" ? "flex" : "hidden lg:flex"}
          />
        ) : interviewer ? null : (
        <SimRightPanel
          allocations={allocations}
          maxSubmissions={maxSubmissions}
          submitCount={snapshots.length}
          snapshots={snapshots}
          disabled={!!evaluation || editLocked}
          onChange={handleAllocationChange}
          onSubmit={handleSubmitAllocation}
          onReset={handleResetAllocation}
          className={mobileTab === "alloc" ? "flex" : "hidden lg:flex"}
        />
        )}
      </div>

      {/* 底栏 — 仅 < lg 显示 */}
      <div
        className="flex h-12 shrink-0 items-stretch border-t border-line lg:hidden"
        style={{ background: "var(--fs-surface)" }}
      >
        {(
          [
            { id: "info", label: "背景" },
            { id: "chat", label: "对话" },
            ...(interviewer && !showCard ? [] : [{ id: "alloc", label: showCard ? "卡片" : "配置" }] as const),
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setMobileTab(t.id)}
            className="flex flex-1 items-center justify-center text-[13px] font-medium"
            style={{
              color: mobileTab === t.id ? "var(--fs-primary)" : "var(--fs-ink-3)",
              borderTop:
                mobileTab === t.id
                  ? "2px solid var(--fs-primary)"
                  : "2px solid transparent",
            }}
          >
            {t.label}
          </button>
        ))}
        {/* 手机和平板上学习伙伴和反馈收进底栏，不再悬浮挡住内容（审计 2-3、2-4） */}
        {!assessment && <button
          type="button"
          onClick={() => setBuddyOpen(!buddyOpen)}
          className="flex w-14 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium"
          style={{ color: buddyOpen ? "var(--fs-primary)" : "var(--fs-ink-3)", borderLeft: "1px solid var(--fs-line)" }}
        >
          <Bot className="size-4" />
          提问
        </button>}
        <button
          type="button"
          onClick={openFeedback}
          className="flex w-14 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium"
          style={{ color: "var(--fs-ink-3)" }}
        >
          <MessageSquarePlus className="size-4" />
          反馈
        </button>
      </div>

      {/* 学习伙伴：电脑由顶栏打开，手机和平板由底栏打开 */}
      {!assessment && <StudyBuddyPanel
        taskId={taskId}
        taskInstanceId={taskInstanceId}
        preview={isPreview}
        open={buddyOpen}
        onOpenChange={setBuddyOpen}
      />}
    </div>

    {reviewing && (
      <SubmitReviewView
        taskName={taskName}
        messages={messages}
        isPreview={isPreview ?? false}
        interviewer={interviewer}
        allocations={reviewAllocations}
        sentAllocations={snapshots}
        maxAllocationSends={maxSubmissions}
        card={reviewCard}
        check={isPreview ? null : reviewCheck}
        attempts={!isPreview && reviewCheck.state === "ready" ? describeAttempts(reviewCheck.used, attemptsAllowed) : null}
        acceptedEarlier={acceptedEarlier}
        busy={isSending}
        submitting={isSubmitting || isEvaluating}
        submitError={submitError}
        onRecheck={() => setRecheckNonce((n) => n + 1)}
        menu={<>{feedbackEntry("md:inline-flex")}{moreMenu}</>}
        onBack={() => leaveReview("chat")}
        onReply={() => leaveReview("reply")}
        onAdjust={() => leaveReview("alloc")}
        onConfirm={() => void handleConfirmSubmit()}
      />
    )}

    <AlertDialog open={redoConfirmOpen} onOpenChange={setRedoConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>重新开始这次对话？</AlertDialogTitle>
          <AlertDialogDescription>
            会清空当前的对话、{showCard ? "卡片" : interviewer ? "回答" : "配置"}和本机草稿，从头开始，清空后找不回来。已经交过的答卷不受影响，重来本身不算一次提交。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              handleRedo();
              if (reviewing) leaveReview("chat");
              toast.success("已重新开始");
            }}
            variant="destructive"
          >
            确认重来
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

// ---------- Sub-components ----------

// PR-SIM-1c · D1 防作弊：学生提交后的静态「已提交，等待成绩公布」视图。
// 评估在后台异步进行，公布由教师控制（参见 PR-SIM-1a/1b）。
// 这里不做 polling — 学生可关页面去 /grades 看后续状态变更。
function SimulationSubmittedView({
  taskName,
  onBack,
  onViewGrades,
}: {
  taskName: string;
  onBack: () => void;
  onViewGrades: () => void;
}) {
  return (
    <div
      className="flex h-screen flex-col items-center justify-center gap-6"
      style={{ background: "var(--fs-bg)" }}
    >
      <SubmissionProcessingCard
        title={taskName}
        onBack={onBack}
        onViewGrades={onViewGrades}
      />
    </div>
  );
}

/** 电脑顶栏里的「学习伙伴」「反馈」：以前悬浮着，会压住右边的配置栏。窄于 1024px 的对话页在底栏；没有底栏的预览页在平板上仍放顶栏，只显示图标 */
function TopbarEntry({ icon: Icon, label, className, ...props }: { icon: LucideIcon; label: string } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn("hidden items-center gap-1 rounded-md border border-white/20 px-2 py-1.5 text-[12px] font-semibold text-white/85 transition hover:opacity-90 aria-expanded:bg-white/15 lg:inline-flex", className)}
      {...props}
    >
      <Icon size={13} />
      <span className="hidden lg:inline">{label}</span>
    </button>
  );
}

function MoodMeter({
  activeIndex,
  label,
  tone,
}: {
  activeIndex: number;
  label: string;
  tone: "good" | "warn" | "bad" | "neutral";
}) {
  const accent =
    tone === "good"
      ? "#51C08E"
      : tone === "warn"
        ? "#E6B34C"
        : tone === "bad"
          ? "#E07A5F"
          : "#9ca3af";
  return (
    <div
      className="inline-flex items-center gap-2 rounded-full px-3 py-1"
      style={{ background: "rgba(255,255,255,0.08)" }}
      aria-label={`客户情绪 ${label}`}
    >
      <span className="text-[10.5px] font-semibold tracking-[1px] text-white/60">
        客户情绪
      </span>
      <span className="flex gap-[2px]" aria-hidden>
        {MOOD_BANDS.map((band, i) => {
          const active = i <= activeIndex;
          let bg = "rgba(255,255,255,0.2)";
          if (active) {
            if (band.tone === "good") bg = "#51C08E";
            else if (band.tone === "warn") bg = "#E6B34C";
            else if (band.tone === "bad") bg = "#E07A5F";
            else bg = "rgba(255,255,255,0.55)";
          }
          return (
            <span
              key={i}
              className="block h-1 w-4 rounded-[1px]"
              style={{ background: bg }}
            />
          );
        })}
      </span>
      <span
        className="text-[11.5px] font-semibold"
        style={{ color: accent }}
      >
        {label}
      </span>
    </div>
  );
}

function SimLeftRail({
  scenario,
  requirements,
  scoringCriteria,
  className,
}: {
  scenario: string;
  requirements?: string[];
  scoringCriteria: ScoringCriterion[];
  className?: string;
}) {
  return (
    <aside
      className={`w-full shrink-0 flex-col lg:flex lg:w-[280px] ${className ?? "flex"}`}
      style={{
        background: "var(--fs-surface)",
        borderRight: "1px solid var(--fs-line)",
      }}
    >
      <ScrollArea className="h-full">
        {/* Scenario card */}
        <div
          className="px-[18px] py-5"
          style={{ borderBottom: "1px solid var(--fs-line-2)" }}
        >
          <div
            className="mb-2.5 text-[10.5px] font-semibold uppercase tracking-[1px]"
            style={{ color: "var(--fs-ink-5)" }}
          >
            背景情景
          </div>
          <p
            className="whitespace-pre-wrap text-[12.5px] leading-[1.6]"
            style={{ color: "var(--fs-ink-3)" }}
          >
            {scenario}
          </p>
        </div>

        {/* Requirements / dialog goals */}
        {requirements && requirements.length > 0 && (
          <div
            className="px-[18px] py-4"
            style={{ borderBottom: "1px solid var(--fs-line-2)" }}
          >
            <div className="mb-2.5 flex items-center justify-between">
              <div
                className="text-[10.5px] font-semibold uppercase tracking-[1px]"
                style={{ color: "var(--fs-ink-5)" }}
              >
                对话目标
              </div>
              <span
                className="fs-num text-[10.5px]"
                style={{ color: "var(--fs-ink-5)" }}
              >
                {requirements.length} 条
              </span>
            </div>
            {requirements.map((req, i) => (
              <div
                key={i}
                className="mb-[3px] flex items-start gap-2 rounded-md px-2.5 py-2"
              >
                <span
                  className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full"
                  style={{ border: "1.5px solid var(--fs-line)" }}
                >
                  <span
                    className="block h-[5px] w-[5px] rounded-full"
                    style={{ background: "var(--fs-ink-5)" }}
                  />
                </span>
                <span
                  className="text-[12px] leading-[1.55]"
                  style={{ color: "var(--fs-ink-3)" }}
                >
                  {req}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Rubric reference */}
        <div className="px-[18px] py-4">
          <div
            className="mb-2.5 text-[10.5px] font-semibold uppercase tracking-[1px]"
            style={{ color: "var(--fs-ink-5)" }}
          >
            评分对照
          </div>
          {scoringCriteria.map((c) => (
            <div
              key={c.id}
              className="mb-[3px] flex items-center justify-between rounded-md px-2.5 py-1.5"
            >
              <span
                className="inline-flex items-center gap-1.5 text-[12px]"
                style={{ color: "var(--fs-ink-3)" }}
              >
                <span
                  className="block h-2 w-2 rounded-full"
                  style={{ border: "1.5px solid var(--fs-line)" }}
                />
                {c.label}
              </span>
              <span
                className="fs-num text-[11px]"
                style={{ color: "var(--fs-ink-5)" }}
              >
                {c.maxScore} 分
              </span>
            </div>
          ))}
          <div
            className="mt-2.5 rounded-md px-2.5 py-2 text-[11px] leading-[1.5]"
            style={{ background: "var(--fs-bg-alt)", color: "var(--fs-ink-4)" }}
          >
            <Sparkles
              size={10}
              className="mr-1 inline align-[-1px]"
              style={{ color: "var(--fs-sim)" }}
            />
            这是引导你作答用的简要评分指引，最终分数以教师确认为准。
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}

/**
 * 将任意浏览器 MediaRecorder 录到的音频 Blob（webm / mp4 等）转码为 WAV。
 * 走 Web Audio API 解码 → 重写 PCM + 自定义 WAV 头。无外部依赖。
 *
 * mimo Omni STT 只接受 mp3/flac/m4a/wav/ogg；webm 容器无法直接被识别，
 * 因此前端必须转码后再上传。
 */
async function encodeBlobAsWav(blob: Blob): Promise<Blob> {
  const arrayBuf = await blob.arrayBuffer();
  const AudioCtxCtor =
    (window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    }).AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) throw new Error("AudioContext not available");
  const ctx = new AudioCtxCtor();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
    const wav = audioBufferToWav(audioBuffer);
    return new Blob([wav], { type: "audio/wav" });
  } finally {
    if (ctx.state !== "closed") void ctx.close();
  }
}

function audioBufferToWav(audioBuffer: AudioBuffer): ArrayBuffer {
  const numChannels = Math.min(audioBuffer.numberOfChannels, 2);
  const sampleRate = audioBuffer.sampleRate;
  const numSamples = audioBuffer.length;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  // RIFF header
  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, "WAVE");
  // fmt chunk
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  // data chunk
  writeString(view, 36, "data");
  view.setUint32(40, dataSize, true);
  // PCM 16-bit interleaved
  const channelData: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) channelData.push(audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      let sample = channelData[c][i];
      sample = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

function SimChat({
  messages,
  isSending,
  inputValue,
  setInputValue,
  onSend,
  disabled,
  messagesEndRef,
  scenario,
  className,
  quoteTargets = [],
  quoteCanAdd = false,
  quoteExclude,
  onQuote,
  interviewer = false,
  composerRef,
  note,
}: {
  messages: TranscriptMessage[];
  isSending: boolean;
  inputValue: string;
  setInputValue: React.Dispatch<React.SetStateAction<string>>;
  onSend: () => void;
  disabled: boolean;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  scenario: string;
  className?: string;
  /** 学生作答卡：客户消息下「引用到卡片」菜单里的各项名称 */
  quoteTargets?: string[];
  /** 菜单里是否给「新加一项」 */
  quoteCanAdd?: boolean;
  /** 不给「引用到卡片」的消息（客户对卡片本身的回应） */
  quoteExclude?: ReadonlySet<string>;
  /** slot 为 -1 表示新加一项 */
  onQuote?: (m: TranscriptMessage, slot: number) => void;
  /** 新教学模式：AI 访谈学生 */
  interviewer?: boolean;
  /** 从交卷预览点「去回复」回来时把光标放进输入框 */
  composerRef?: React.Ref<HTMLTextAreaElement>;
  /** 输入框上方的一句说明 */
  note?: string;
}) {
  // 手机没有实体键盘，不提示 Enter / Shift + Enter（审计 2-3）
  const touchOnly = useMediaQuery("(hover: none) and (pointer: coarse)");
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => {
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function transcribeAudio(blob: Blob): Promise<boolean> {
    setTranscribing(true);
    try {
      // mimo Omni 只接受 mp3/flac/m4a/wav/ogg，浏览器 MediaRecorder 默认录 webm。
      // 用 Web Audio API 解码后手写 wav 头打包，确保上传到后端一定是 wav 真实数据。
      let wavBlob: Blob;
      try {
        wavBlob = await encodeBlobAsWav(blob);
      } catch (encErr) {
        console.error("[stt] webm->wav encode failed", encErr);
        toast.error("浏览器无法转码录音，请使用浏览器实时识别或手动输入。");
        return true; // 不再降级浏览器（已经提示）
      }
      const formData = new FormData();
      formData.set("audio", wavBlob, `simulation-${Date.now()}.wav`);
      const res = await fetch("/api/ai/speech-to-text", {
        method: "POST",
        body: formData,
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "语音识别失败");
        return false;
      }
      const text = String(json.data?.text || "").trim();
      const canFallback = json.data?.canFallback !== false;
      if (text) {
        setInputValue((prev) => (prev ? `${prev}\n${text}` : text));
        toast.success(json.data?.message || "语音已转成文字，请确认后发送");
        return true;
      } else if (canFallback) {
        toast.warning(
          json.data?.message
            ? `${json.data.message} 已切换为浏览器实时识别，请再说一遍。`
            : "云端语音识别没有返回文本，已切换为浏览器实时识别，请再说一遍。",
        );
        return false;
      } else {
        toast.error(json.data?.message || "云端语音识别暂不可用");
        return true; // 阻止再降级浏览器，因为后端明确不支持
      }
    } catch {
      toast.warning("云端语音识别失败，已切换为浏览器实时识别，请再说一遍。");
      return false;
    } finally {
      setTranscribing(false);
    }
  }

  async function startCloudSpeechToText() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        toast.error("录音失败，请检查浏览器麦克风权限");
      };
      recorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        setRecording(false);
        if (blob.size > 0) {
          void transcribeAudio(blob).then((ok) => {
            if (!ok) startBrowserSpeechToText();
          });
        } else {
          toast.error("没有录到音频，请重试");
        }
      };
      recorder.start();
      setRecording(true);
      toast.message("正在录音，再点一次“停止”后转文字");
      return true;
    } catch (err) {
      const name = (err as Error)?.name;
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        toast.error("浏览器麦克风权限被拒绝，请到系统设置中打开后重试。");
      } else if (name === "NotFoundError") {
        toast.error("未检测到麦克风设备，请检查后重试。");
      } else if (name === "SecurityError") {
        toast.error("安全策略拒绝访问麦克风（请使用 HTTPS 或 localhost）。");
      }
      return false;
    }
  }

  function startBrowserSpeechToText() {
    if (typeof window === "undefined") return;
    const speechWindow = window as typeof window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const SpeechRecognition =
      speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast.error("当前浏览器不支持本地语音识别，请先手动输入；后端云端 STT 需要配置后启用。");
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = "zh-CN";
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((result) => result[0]?.transcript || "")
        .join("")
        .trim();
      if (transcript) {
        setInputValue((prev) => (prev ? `${prev}\n${transcript}` : transcript));
        toast.success("语音已转成文字，请确认后发送");
      }
    };
    recognition.onerror = (event: { error?: string }) => {
      const code = event?.error || "";
      if (code === "not-allowed" || code === "service-not-allowed") {
        toast.error("浏览器麦克风权限被拒绝，请到系统设置中打开后重试。");
      } else if (code === "no-speech") {
        toast.warning("没听到声音，请贴近麦克风后重试。");
      } else {
        toast.error("语音识别失败，请重试或手动输入");
      }
    };
    recognition.onend = () => setListening(false);
    setListening(true);
    try {
      recognition.start();
    } catch {
      toast.error("无法启动语音识别，请稍后再试或手动输入");
      setListening(false);
    }
  }

  async function handleSpeechToText() {
    if (recording) {
      mediaRecorderRef.current?.stop();
      return;
    }
    if (listening || transcribing) return;
    const startedCloud = await startCloudSpeechToText();
    if (!startedCloud) startBrowserSpeechToText();
  }

  return (
    <main
      className={`min-w-0 flex-1 flex-col ${className ?? "flex"}`}
      style={{ background: "var(--fs-bg)" }}
    >
      {/* Messages */}
      <div className="min-h-0 flex-1">
        <ScrollArea className="h-full">
          <div className="flex flex-col gap-4 px-4 py-4 xl:px-10 xl:py-6">
            {/* Scene callout */}
            <div
              className="rounded-[10px] px-4 py-3 text-center text-[12px] leading-[1.6]"
              style={{
                background: "var(--fs-surface)",
                border: "1px dashed var(--fs-line)",
                color: "var(--fs-ink-4)",
              }}
            >
              <span
                className="mr-1.5 rounded-[3px] px-2 py-0.5 text-[10px] font-bold tracking-[1px]"
                style={{ background: "var(--fs-ink)", color: "#fff" }}
              >
                场景
              </span>
              {scenario}
            </div>

            {messages.map((msg) => (
              <SimMsg key={msg.id} m={msg} interviewer={interviewer} quoteTargets={quoteTargets} quoteCanAdd={quoteCanAdd} onQuote={quoteExclude?.has(msg.id) ? undefined : onQuote} />
            ))}

            {isSending && (
              <div className="flex justify-start gap-3">
                <div
                  className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-lg text-[13px] font-semibold text-white"
                  style={{ background: "linear-gradient(135deg, #3B5A8C, #5B7B9C)" }}
                >
                  客
                </div>
                <div
                  className="rounded-[14px] rounded-bl-[4px] px-4 py-3 shadow-sm"
                  style={{
                    background: "var(--fs-surface)",
                    border: "1px solid var(--fs-line)",
                  }}
                >
                  <Loader2
                    className="size-4 animate-spin"
                    style={{ color: "var(--fs-ink-5)" }}
                  />
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </ScrollArea>
      </div>

      {/* Composer */}
      <div
        className="shrink-0 px-4 pb-4 pt-2 xl:px-10 xl:pb-6 xl:pt-4"
        style={{
          background: "var(--fs-bg)",
          borderTop: "1px solid var(--fs-line-2)",
        }}
      >
        {note && (
          <p role="status" className="mb-1.5 px-1 text-[12px]" style={{ color: "var(--fs-ink-4)" }}>
            {note}
          </p>
        )}
        <div
          className="rounded-xl p-2.5"
          style={{
            background: "var(--fs-surface)",
            border: "1.5px solid var(--fs-line)",
            boxShadow: "var(--fs-shadow)",
          }}
        >
          <Textarea
            ref={composerRef}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (isSendKey(e)) {
                e.preventDefault();
                onSend();
              }
            }}
            placeholder={touchOnly ? "继续对话…" : "继续对话…（Enter 发送，Shift + Enter 换行）"}
            rows={3}
            disabled={isSending || disabled}
            className="resize-none border-none bg-transparent p-0 text-[13.5px] leading-[1.65] shadow-none focus-visible:ring-0"
          />
          <div
            className="mt-1 flex items-center justify-between pt-1.5"
            style={{ borderTop: "1px solid var(--fs-line-2)" }}
          >
            <div
              className="fs-num text-[11px]"
              style={{ color: "var(--fs-ink-5)" }}
            >
              字数{" "}
              <span style={{ color: "var(--fs-ink-3)" }}>{inputValue.length}</span>
              {inputValue.length > MAX_MESSAGE_CHARS * 0.9 && ` / ${MAX_MESSAGE_CHARS}`}
              {inputValue.length > MAX_MESSAGE_CHARS && "，太长了，请分成几句发"}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSpeechToText}
                disabled={isSending || disabled || listening || transcribing}
                className="inline-flex items-center gap-1 rounded-[7px] px-3 py-[7px] text-[12px] font-semibold transition disabled:cursor-not-allowed"
                style={{
                  background: listening || recording || transcribing ? "var(--fs-sim-soft)" : "var(--fs-bg-alt)",
                  color: listening || recording || transcribing ? "var(--fs-sim)" : "var(--fs-ink-4)",
                }}
                aria-label="语音转文字"
              >
                {listening || transcribing ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Mic size={12} />
                )}
                {recording ? "停止" : listening || transcribing ? "识别中" : "语音"}
              </button>
              <button
                type="button"
                onClick={onSend}
                disabled={!inputValue.trim() || isSending || disabled}
                className="inline-flex items-center gap-1 rounded-[7px] px-[18px] py-[7px] text-[12.5px] font-semibold transition disabled:cursor-not-allowed"
                style={{
                  background: inputValue.trim() && !isSending && !disabled
                    ? "var(--fs-primary)"
                    : "var(--fs-bg-alt)",
                  color: inputValue.trim() && !isSending && !disabled
                    ? "var(--fs-primary-fg)"
                    : "var(--fs-ink-5)",
                }}
              >
                {isSending ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <>
                    发送 <ChevronRight size={11} />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

function SimMsg({
  m,
  quoteTargets = [],
  quoteCanAdd = false,
  onQuote,
  interviewer = false,
}: {
  m: TranscriptMessage;
  interviewer?: boolean;
  quoteTargets?: string[];
  quoteCanAdd?: boolean;
  onQuote?: (m: TranscriptMessage, slot: number) => void;
}) {
  const isAI = m.role === "ai";
  const moodInfo = isAI && !interviewer && m.mood ? MOOD_COLORS[m.mood] : null;
  const time = new Date(m.timestamp).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <div
      className={`flex items-start gap-3 ${isAI ? "" : "flex-row-reverse"}`}
    >
      <div
        className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-lg text-[13px] font-semibold text-white"
        style={{
          background: isAI
            ? "linear-gradient(135deg, #3B5A8C, #5B7B9C)"
            : "var(--fs-ink)",
        }}
      >
        {isAI ? (interviewer ? "访" : "客") : "我"}
      </div>
      <div
        className={`flex max-w-[70%] flex-col ${isAI ? "items-start" : "items-end"}`}
      >
        <div
          className={`mb-1 flex items-center gap-2 ${isAI ? "" : "flex-row-reverse"}`}
        >
          <span
            className="text-[11.5px] font-semibold"
            style={{ color: "var(--fs-ink-3)" }}
          >
            {isAI ? (interviewer ? "访谈者" : "客户") : interviewer ? "你" : "你（理财顾问）"}
          </span>
          <span
            className="fs-num text-[10.5px]"
            style={{ color: "var(--fs-ink-5)" }}
          >
            {time}
          </span>
        </div>
        <div
          className="px-3.5 py-2.5 text-[13.5px] leading-[1.7]"
          style={{
            borderRadius: isAI ? "4px 14px 14px 14px" : "14px 4px 14px 14px",
            background: isAI ? "var(--fs-surface)" : "var(--fs-ink)",
            color: isAI ? "var(--fs-ink-2)" : "#fff",
            border: isAI ? "1px solid var(--fs-line)" : "none",
            boxShadow: isAI ? "var(--fs-shadow)" : "0 2px 6px rgba(15,22,35,0.08)",
          }}
        >
          <p className="whitespace-pre-wrap">{m.text}</p>
        </div>

        {/* Mood chip below AI message */}
        {moodInfo && (
          <div
            className="mt-1.5 inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              background:
                moodInfo.tone === "good"
                  ? "var(--fs-success-soft)"
                  : moodInfo.tone === "warn"
                    ? "var(--fs-warn-soft)"
                    : moodInfo.tone === "bad"
                      ? "var(--fs-danger-soft)"
                      : "var(--fs-bg-alt)",
              color:
                moodInfo.tone === "good"
                  ? "var(--fs-success-deep)"
                  : moodInfo.tone === "warn"
                    ? "var(--fs-warn)"
                    : moodInfo.tone === "bad"
                      ? "var(--fs-danger)"
                      : "var(--fs-ink-4)",
            }}
          >
            <span aria-hidden>●</span>
            <span>{moodInfo.label}</span>
          </div>
        )}

        {isAI && onQuote && (quoteTargets.length > 0 || quoteCanAdd) && m.text.trim() && (
          <div className="mt-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-medium"
                  style={{ border: "1px solid var(--fs-line)", background: "var(--fs-surface)", color: "var(--fs-primary)" }}
                >
                  <Quote className="size-3" aria-hidden="true" />
                  引用到卡片
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-[200px]">
                {quoteTargets.map((label, slot) => (
                  <DropdownMenuItem key={slot} onSelect={() => onQuote(m, slot)} className="text-[12.5px]">
                    引用到 {label}
                  </DropdownMenuItem>
                ))}
                {quoteCanAdd && (
                  <>
                    {quoteTargets.length > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuItem onSelect={() => onQuote(m, -1)} className="text-[12.5px]">
                      ＋ 作为新的一项
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* PR-7B: Socratic hint from learning buddy — surfaced when student perf low or off-track */}
        {isAI && m.hint && (
          <div
            className="mt-1.5 flex items-center gap-1.5 rounded-r-md px-2.5 py-1.5 text-[11px]"
            style={{
              background: "var(--fs-sim-soft)",
              borderLeft: "3px solid var(--fs-sim)",
              color: "var(--fs-ink-3)",
            }}
          >
            <Sparkles size={10} style={{ color: "var(--fs-sim)" }} />
            <span>学习伙伴：{m.hint}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function SimRightPanel({
  allocations,
  maxSubmissions,
  submitCount,
  snapshots,
  disabled,
  onChange,
  onSubmit,
  onReset,
  className,
}: {
  allocations: AssetAllocation["sections"];
  maxSubmissions: number;
  submitCount: number;
  snapshots: AllocationSnapshot[];
  disabled: boolean;
  onChange: (s: number, i: number, v: number) => void;
  onSubmit: () => void;
  onReset: () => void;
  className?: string;
}) {
  if (allocations.length === 0) {
    return (
      <aside
        className={`w-full shrink-0 flex-col lg:w-[320px] ${className ?? "flex"}`}
        style={{
          background: "var(--fs-surface)",
          borderLeft: "1px solid var(--fs-line)",
        }}
      >
        <div
          className="px-[18px] py-3.5"
          style={{ borderBottom: "1px solid var(--fs-line-2)" }}
        >
          <div
            className="text-[13px] font-semibold"
            style={{ color: "var(--fs-ink)" }}
          >
            为客户配资产
          </div>
        </div>
        <p
          className="px-[18px] py-6 text-center text-[12px]"
          style={{ color: "var(--fs-ink-5)" }}
        >
          此任务无需资产配置
        </p>
      </aside>
    );
  }

  // Use first section as primary allocation surface; sum across all sections kept for compat.
  const flatItems = allocations.flatMap((s, sIdx) =>
    s.items.map((it, iIdx) => ({
      ...it,
      sectionIdx: sIdx,
      itemIdx: iIdx,
      sectionLabel: s.label,
      color: DONUT_COLORS[(sIdx * 10 + iIdx) % DONUT_COLORS.length],
    }))
  );
  const totalSum = flatItems.reduce((s, a) => s + a.value, 0);
  const balanced = totalSum === 100;

  return (
    <aside
      className={`w-full shrink-0 flex-col lg:w-[320px] ${className ?? "flex"}`}
      style={{
        background: "var(--fs-surface)",
        borderLeft: "1px solid var(--fs-line)",
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-[18px] py-3.5"
        style={{ borderBottom: "1px solid var(--fs-line-2)" }}
      >
        <div>
          <div
            className="text-[13px] font-semibold"
            style={{ color: "var(--fs-ink)" }}
          >
            为客户配资产
          </div>
          <div
            className="mt-0.5 text-[11px]"
            style={{ color: "var(--fs-ink-5)" }}
          >
            调整后可「提交给客户」，听听客户的反馈
          </div>
        </div>
        <span
          className="fs-num rounded-[4px] px-2 py-0.5 text-[10.5px] font-bold tracking-[0.5px]"
          style={{
            background: balanced ? "var(--fs-success-soft)" : "var(--fs-warn-soft)",
            color: balanced ? "var(--fs-success-deep)" : "var(--fs-warn)",
          }}
        >
          合计 {totalSum}%
        </span>
      </div>

      <ScrollArea className="flex-1">
        {/* Donut */}
        <div
          className="px-[18px] py-[18px]"
          style={{ borderBottom: "1px solid var(--fs-line-2)" }}
        >
          <SimDonut items={flatItems} totalSum={totalSum} />
        </div>

        {/* Sliders */}
        <div className="px-[18px] py-3">
          {flatItems.map((it) => (
            <SimSlider
              key={`${it.sectionIdx}-${it.itemIdx}`}
              label={it.label}
              value={it.value}
              color={it.color}
              disabled={disabled}
              onChange={(v) => onChange(it.sectionIdx, it.itemIdx, v)}
            />
          ))}
        </div>
      </ScrollArea>

      {/* Footer actions */}
      <div
        className="px-[18px] py-3"
        style={{
          borderTop: "1px solid var(--fs-line-2)",
          background: "var(--fs-bg-alt)",
        }}
      >
        {snapshots.length > 0 && (
          <div
            className="mb-2 rounded-md px-2.5 py-1.5 text-[11px] leading-[1.45]"
            style={{
              background: "var(--fs-success-soft)",
              border: "1px solid var(--fs-line)",
              color: "var(--fs-success-deep)",
            }}
          >
            <b>已向客户提交 {snapshots.length} 次配置</b>
            <span className="ml-1.5 text-[10.5px] opacity-80">
              最近：第 {snapshots[snapshots.length - 1].turn} 轮
            </span>
          </div>
        )}
        <div
          className="mb-2.5 rounded-md px-2.5 py-2 text-[11px] leading-[1.5]"
          style={{
            background: "var(--fs-surface)",
            border: "1px solid var(--fs-line)",
            color: "var(--fs-ink-4)",
          }}
        >
          <b style={{ color: "var(--fs-sim)" }}>提示：</b>
          调整后点「提交给客户」听反馈；客户会针对配置具体项给出回应。
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={onReset}
            disabled={disabled}
            className="flex-1 rounded-md py-2 text-[11.5px] font-medium transition disabled:opacity-50"
            style={{
              background: "var(--fs-surface)",
              border: "1px solid var(--fs-line)",
              color: "var(--fs-ink-3)",
            }}
          >
            重置
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={disabled || submitCount >= maxSubmissions}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md py-2 text-[11.5px] font-semibold transition disabled:opacity-50"
            style={{ background: "var(--fs-ink)", color: "#fff" }}
          >
            <Check size={11} />
            提交给客户 ({submitCount}/{maxSubmissions})
          </button>
        </div>
      </div>
    </aside>
  );
}

function SimSlider({
  label,
  value,
  color,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  color: string;
  disabled: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <div className="mb-3.5">
      <div className="mb-1.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span
            className="block h-2 w-2 shrink-0 rounded-[2px]"
            style={{ background: color }}
          />
          <span
            className="text-[12px] font-medium"
            style={{ color: "var(--fs-ink-2)" }}
          >
            {label}
          </span>
        </div>
        <span
          className="fs-num text-[12px] font-semibold"
          style={{ color: "var(--fs-ink)" }}
        >
          {value}%
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(+e.target.value)}
        className="h-[5px] w-full cursor-pointer appearance-none rounded-[3px] outline-none disabled:cursor-not-allowed"
        style={{
          background: `linear-gradient(to right, ${color} 0%, ${color} ${value}%, var(--fs-line-2) ${value}%, var(--fs-line-2) 100%)`,
        }}
        aria-label={`${label} 配比`}
      />
    </div>
  );
}

function SimDonut({
  items,
  totalSum,
}: {
  items: Array<{ label: string; value: number; color: string }>;
  totalSum: number;
}) {
  const total = totalSum || 1;
  const size = 160;
  const r = 55;
  const cx = size / 2;
  const cy = size / 2;

  // Pre-compute prefix sums so .map() stays pure (no mid-render mutation).
  const prefixStarts: number[] = [];
  let running = 0;
  for (const it of items) {
    prefixStarts.push(running);
    running += it.value;
  }

  return (
    <div className="flex items-center gap-4">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="h-[120px] w-[120px] shrink-0"
        aria-label="资产配比图"
      >
        {items.map((a, i) => {
          if (a.value === 0) return null;
          const accStart = prefixStarts[i];
          const accEnd = accStart + a.value;
          const startAng = (accStart / total) * 2 * Math.PI - Math.PI / 2;
          const endAng = (accEnd / total) * 2 * Math.PI - Math.PI / 2;
          const x1 = cx + r * Math.cos(startAng);
          const y1 = cy + r * Math.sin(startAng);
          const x2 = cx + r * Math.cos(endAng);
          const y2 = cy + r * Math.sin(endAng);
          const large = a.value / total > 0.5 ? 1 : 0;
          return (
            <path
              key={i}
              d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`}
              fill={a.color}
              opacity={0.9}
            />
          );
        })}
        <circle cx={cx} cy={cy} r={32} fill="var(--fs-surface)" />
        <text
          x={cx}
          y={cy - 2}
          fontSize="10.5"
          fill="var(--fs-ink-5)"
          textAnchor="middle"
        >
          当前
        </text>
        <text
          x={cx}
          y={cy + 12}
          fontSize="14"
          fontWeight="700"
          fill="var(--fs-ink)"
          textAnchor="middle"
          className="fs-num"
        >
          {totalSum}%
        </text>
      </svg>
      <div className="flex flex-1 flex-col gap-1">
        {items.map((a, i) => (
          <div
            key={i}
            className="flex items-center gap-1.5 text-[10.5px]"
          >
            <span
              className="block h-2 w-2 shrink-0 rounded-[2px]"
              style={{ background: a.color }}
            />
            <span
              className="flex-1 truncate"
              style={{ color: "var(--fs-ink-4)" }}
            >
              {a.label}
            </span>
            <span
              className="fs-num font-semibold"
              style={{ color: "var(--fs-ink-3)" }}
            >
              {a.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
