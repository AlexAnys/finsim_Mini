"use client";

import { submissionRequestId, finishSubmissionRequest, submissionRefusal } from "@/lib/utils/submission-request";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import { CheckCircle, AlertCircle, BookOpen, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { RunnerTopbar } from "@/components/runner/runner-topbar";
import { RunnerMetaTimer } from "@/components/runner/runner-meta";
import { SHORT_ANSWER_MAX } from "@/lib/utils/task-answer-limits";
import { SubmissionProcessingCard } from "@/components/runner/submission-processing-card";
import { QuizMasteryReport, type MasteryReport } from "./quiz-mastery-report";
import { quizOptions, trueFalseOptions } from "@/lib/utils/task-quiz-options";
import { errorText } from "@/lib/utils/error-text";

// ---------- Types ----------

interface QuizOption {
  label: string;
  content: string;
}

interface AdaptiveQuestion {
  id: string;
  type: "single_choice" | "multiple_choice" | "true_false" | "short_answer";
  prompt: string;
  options: QuizOption[] | null;
  points: number;
}

interface AdaptiveProgress {
  answered: number;
  maxQuestions: number;
  coveredKnowledgePoints: number;
}

interface AdaptiveRunnerProps {
  taskId: string;
  taskInstanceId: string;
  taskVersion?: number;
  taskName: string;
  userId: string;
  taskSubtitle?: string;
  isPreview?: boolean;
}

type AnswerValue = string | string[];

interface AnsweredQuestion {
  questionId: string;
  type: AdaptiveQuestion["type"];
  prompt: string;
  options: QuizOption[] | null;
  answer: AnswerValue;
  correct: boolean;
  correctOptionIds: string[];
}

function normalizeOptions(raw: unknown): QuizOption[] | null {
  return Array.isArray(raw) ? quizOptions(raw) : null;
}

/** setTimeout 最长只能等约 24.8 天，再长会立刻触发 */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** 每秒走一次的钟隔了这么久才又走：手机锁屏或电脑睡了，刚醒。浏览器给后台标签页最慢一分钟走一次，所以要比一分钟长 */
const ASLEEP_MS = 65_000;
/** 到点一分钟以后才亮屏的，才当成离开以后又回来；刚到点的那半分钟页面写着「之后自动交卷」，照旧自动交 */
const BACK_LATE_MS = 60_000;
/** 到点后服务器多收 30 秒；到第 26 秒把手上写的送出去，万一断网还来得及再试一次 */
const LATE_SEND_MS = 26_000;

/** 网络断了或服务器出错时，隔 3 秒再试；keepGoing 返回 false 就不再试 */
async function postRetrying(url: string, body: unknown, keepGoing: (tried: number) => boolean): Promise<Response> {
  for (let tried = 1; ; tried++) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status < 500 || !keepGoing(tried)) return res;
    } catch (err) {
      if (!keepGoing(tried)) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function isBlank(answer: string | string[] | null | undefined): boolean {
  return Array.isArray(answer) ? answer.length === 0 : !answer?.trim();
}

export function QuizAdaptiveRunner({
  taskId,
  taskInstanceId,
  taskVersion,
  taskName,
  userId,
  taskSubtitle,
  isPreview,
}: AdaptiveRunnerProps) {
  const router = useRouter();
  const [currentQuestion, setCurrentQuestion] = useState<AdaptiveQuestion | null>(null);
  const [currentAnswer, setCurrentAnswer] = useState<AnswerValue>("");
  const [history, setHistory] = useState<Array<{ questionId: string; correct: boolean }>>([]);
  const [answeredHistory, setAnsweredHistory] = useState<AnsweredQuestion[]>([]);
  const [progress, setProgress] = useState<AdaptiveProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [masteryReport, setMasteryReport] = useState<MasteryReport | null>(null);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 正在判这一题：简答题要等 AI 几秒，期间不能再点，否则一题会算两遍
  const [checking, setChecking] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // 因为到时间才结束的（包括离开以后过了时间再打开）
  const [timedOut, setTimedOut] = useState(false);
  // 学生回到页面时（再打开，或锁屏后亮屏），测验时间过了、作业也截止了：现在交会扣分，先告诉学生，由学生自己点
  const [backLate, setBackLate] = useState(false);
  // 以前交过一份：这次不自动交，免得没做完的盖掉原来的成绩，由学生自己决定
  const [handedInBefore, setHandedInBefore] = useState(false);
  const [nothingAnswered, setNothingAnswered] = useState(false);
  const submittingRef = useRef(false);
  const startTimeRef = useRef(Date.now());
  // 限时测验的截止时刻（按本机时钟算，由服务器给的剩余秒数换算）；不限时为 null
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timeLeft = deadline === null ? null : Math.ceil((deadline - now) / 1000);
  const pastDeadline = () => deadline !== null && Date.now() >= deadline;
  // 上次看钟的时刻、上次睡醒的时刻、上次向服务器问到状态的时刻
  const clockRef = useRef({ seen: Date.now(), woke: 0, asked: 0 });
  // 睡醒后重排一遍计时器：有的浏览器睡着时计时器也停，醒来还要接着等原来剩下的时间
  const [woke, setWoke] = useState(0);
  const wokeAt = useCallback(() => {
    const clock = clockRef.current;
    const time = Date.now();
    if (time - clock.seen > ASLEEP_MS) clock.woke = time;
    clock.seen = time;
    return clock.woke;
  }, []);
  // 报告页也有倒计时，每秒重画一次页面；报告没变就不跟着重画，不然图表一直在闪
  const reportView = useMemo(() => masteryReport && <QuizMasteryReport report={masteryReport} />, [masteryReport]);
  const attemptKey = `finsim_quiz_attempt_${userId}_${taskInstanceId}`;
  const attemptIdRef = useRef<string | null>(typeof window === "undefined" ? null : localStorage.getItem(attemptKey));

  /** 拉下一题（或终态）；currentHistory 是空的、又不是到点，就是刚打开页面 */
  const fetchNext = useCallback(
    async (currentHistory: typeof history, timeUp = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        // Codex-P1-1: taskInstanceId 必填，服务端校验学生班级 access
        const res = await postRetrying(
          `/api/lms/tasks/${taskId}/adaptive-quiz/next`,
          { taskInstanceId, attemptId: attemptIdRef.current ?? undefined, timeUp },
          (tried) => tried < (timeUp ? 5 : 3),
        );
        const data = await res.json();
        if (!data.success) {
          setErrorMsg(data.error?.message ?? "获取下一题失败");
          return;
        }
        if (data.data.attemptId) {
          // 原来那次已被老师删掉、换了新的一次：交卷编号也换新的，不然做完又交不上
          if (attemptIdRef.current && attemptIdRef.current !== data.data.attemptId) finishSubmissionRequest(userId, taskInstanceId);
          attemptIdRef.current = data.data.attemptId;
          localStorage.setItem(attemptKey, data.data.attemptId);
        }
        if (data.data.fallback === "fixed") {
          setFallbackReason(data.data.reason);
          return;
        }
        setHandedInBefore(data.data.handedInBefore === true);
        const end = typeof data.data.secondsLeft === "number" ? Date.now() + data.data.secondsLeft * 1000 : null;
        setNow(Date.now());
        setDeadline(end);
        clockRef.current.asked = Date.now();
        if (data.data.done) {
          if (data.data.handedIn) {
            // 这一次其实已经交上了（回执丢了，或另一台设备先交了）：和交卷成功一样收尾
            localStorage.removeItem(attemptKey);
            finishSubmissionRequest(userId, taskInstanceId);
            setSubmitted(true);
          }
          setTimedOut(data.data.timedOut === true);
          const cameBack = (currentHistory.length === 0 && !timeUp) || (end !== null && wokeAt() > end + BACK_LATE_MS);
          setBackLate(cameBack && data.data.timedOut === true && data.data.pastDue === true);
          setNothingAnswered(data.data.answered === 0);
          setMasteryReport(data.data.masteryReport as MasteryReport);
          return;
        }
        setMasteryReport(null);
        setCurrentQuestion({
          id: data.data.nextQuestion.id,
          type: data.data.nextQuestion.type,
          prompt: data.data.nextQuestion.prompt,
          options: data.data.nextQuestion.type === "true_false"
            ? trueFalseOptions(data.data.nextQuestion.options)
            : normalizeOptions(data.data.nextQuestion.options),
          points: data.data.nextQuestion.points,
        });
        setProgress(data.data.progress);
        // 简答题交过、还没判成就刷新了页面：把上次写的放回去，不用重写
        setCurrentAnswer(
          data.data.nextQuestion.type === "multiple_choice" ? [] : (data.data.nextQuestion.savedAnswer ?? ""),
        );
      } catch {
        setErrorMsg("网络错误，请稍后重试");
      } finally {
        setLoading(false);
      }
    },
    [taskId, taskInstanceId, attemptKey, userId, wokeAt],
  );

  useEffect(() => {
    void fetchNext([]);
  }, [fetchNext]);

  useEffect(() => {
    if (deadline === null || submitted) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      setWoke(wokeAt());
    }, 1000);
    return () => clearInterval(timer);
  }, [deadline, submitted, wokeAt]);

  /**
   * 答完一题：先调 /next 服务端判定 correct（其实服务端没判，本端先 fake 一个 placeholder：用题型推断）
   * 实际：本端没有 correctOptionIds，因此先用 placeholder（让 server 算）
   * 折中方案：每题答完先 POST submit-answer 拿 correct，再调 /next
   *
   * v1 简化：本端通过额外 API 拉 correct（暂用 client-side guess 不靠谱）
   * 改方案：扩 /next API：携带最后一道题的 selectedOptionIds + textAnswer 让服务端判定 correct
   *
   * 实际 v1 实现：next API 在 v1 仍只读 history（已 evaluated）→ 我们调一个 lightweight check API
   * 简化：直接通过 /api/quiz-questions/check-answer endpoint（新建一个最小 API）
   *
   * （implementation simplification: this runner records what student selected and
   * sends to /api/submissions at completion; for adaptive routing we need
   * per-answer correctness — use an inline judge endpoint.）
   */
  async function submitAnswer() {
    if (!currentQuestion || checking) return;
    if (isBlank(currentAnswer)) {
      toast.error("请先作答");
      return;
    }

    // 调 /check-answer 拿 correct
    setChecking(true);
    try {
      // Codex-P1-3 r2: 服务端要求 taskInstanceId 校验班级 access
      const checkBody =
        currentQuestion.type === "short_answer"
          ? { taskInstanceId, attemptId: attemptIdRef.current, textAnswer: currentAnswer }
          : {
              taskInstanceId,
          requestId: submissionRequestId(userId, taskInstanceId),
          taskVersion,
              attemptId: attemptIdRef.current,
              selectedOptionIds: Array.isArray(currentAnswer)
                ? currentAnswer
                : [currentAnswer as string],
            };
      // 到时间自动送出的那次没人再点，断网时在宽限的 30 秒内接着试；同一题重复送只算一次
      const checkRes = await postRetrying(
        `/api/lms/quiz-questions/${currentQuestion.id}/check`,
        checkBody,
        () => deadline !== null && pastDeadline() && Date.now() < deadline + 27_000,
      );
      const checkData = await checkRes.json();
      if (!checkData.success) {
        if (checkData.error?.code === "QUIZ_ATTEMPT_COMPLETE") {
          // 时间到了，或另一个页面已经结束了这次测验：这题不再判，直接拉终态（掌握报告）
          toast.info("本次测验已经结束");
          setCurrentQuestion(null);
          await fetchNext(history, true);
          return;
        }
        toast.error(checkData.error?.message ?? "判定失败");
        return;
      }
      const correct = Boolean(checkData.data.correct);
      const correctOptionIds: string[] = checkData.data.correctOptionIds ?? [];

      const newAnsweredEntry: AnsweredQuestion = {
        questionId: currentQuestion.id,
        type: currentQuestion.type,
        prompt: currentQuestion.prompt,
        options: currentQuestion.options,
        answer: currentAnswer,
        correct,
        correctOptionIds,
      };
      const newHistory = [
        ...history,
        { questionId: currentQuestion.id, correct },
      ];
      const newAnswered = [...answeredHistory, newAnsweredEntry];
      setHistory(newHistory);
      setAnsweredHistory(newAnswered);
      setCurrentQuestion(null); // 阻止 double-click
      await fetchNext(newHistory, pastDeadline());
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setChecking(false);
    }
  }

  // 到点时手上这题写了就自动送出。到点后才写或又改了的，等宽限快结束时再送，不在刚打一个字时就送走。
  // 一直没写的，等宽限（服务器多收 30 秒）过了就结束
  useEffect(() => {
    if (deadline === null || !currentQuestion || checking) return;
    const left = deadline - Date.now();
    if (left + 31_000 > MAX_TIMER_MS) return;
    // 过了第 26 秒才写的，停笔 1 秒就送，最晚第 29 秒；送失败了也是隔 1 秒再试
    const sendIn = left > 0 ? left : Math.max(left + LATE_SEND_MS, Math.min(1000, left + 29_000));
    const send = sendIn > 0 && !isBlank(currentAnswer) ? setTimeout(() => void submitAnswer(), sendIn) : undefined;
    const end = setTimeout(() => {
      setCurrentQuestion(null);
      void fetchNext([], true);
    }, Math.max(0, left + 31_000));
    return () => {
      clearTimeout(send);
      clearTimeout(end);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadline, currentQuestion, currentAnswer, checking, woke]);

  // 时间到了就直接交卷：学生可能已经走开了（包括提前答完、停在报告页没点交卷的），不能等他再点一次。
  // 一题没答的、以前交过一份的、老师预览的、过了截止才回到页面的不自动交
  const autoHandIn = !!masteryReport && !submitted && !isPreview && !handedInBefore && !nothingAnswered && !backLate;
  useEffect(() => {
    if (!autoHandIn || deadline === null) return;
    const left = Math.max(0, deadline - Date.now());
    if (left > MAX_TIMER_MS) return;
    const timer = setTimeout(() => {
      if (submittingRef.current) return;
      if (wokeAt() > Math.max(deadline, clockRef.current.asked)) {
        // 到点以后才睡醒：作业可能已经截止，先问一遍服务器，没截止的照旧自动交
        void fetchNext([], true);
        return;
      }
      toast.info("时间到了，正在自动交卷");
      void finalSubmit();
    }, left);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHandIn, deadline, masteryReport, woke]);

  /** 完成测验时提交全部答案到 /api/submissions（兼容原 quiz 评分流程） */
  async function finalSubmit() {
    if (submittingRef.current) return;
    if (isPreview) {
      setSubmitted(true);
      toast.success("预览完成：未生成学生提交记录");
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);
    const timeSpent = Math.floor((Date.now() - startTimeRef.current) / 1000);
    try {
      const payload = {
        taskType: "quiz" as const,
        taskId,
        taskInstanceId,
        requestId: submissionRequestId(userId, taskInstanceId),
        taskVersion,
        attemptId: attemptIdRef.current ?? undefined,
        answers: answeredHistory.map((a) => ({
          questionId: a.questionId,
          ...(a.type === "short_answer"
            ? { textAnswer: typeof a.answer === "string" ? a.answer : "" }
            : {
                selectedOptionIds: Array.isArray(a.answer)
                  ? a.answer
                  : a.answer
                    ? [a.answer as string]
                    : [],
              }),
        })),
        durationSeconds: timeSpent,
        // Unit 8: 把 masteryReport 透传给后端（grading.service 写入 evaluation.masteryReport）
        masteryReport,
      };
      // 到时间自动交的，学生可能已经走开，断网时多试几次；同一个提交编号，不会多算一份
      const res = await postRetrying("/api/submissions", payload, (tried) => pastDeadline() && tried < 5);
      if (!res.ok) {
        throw submissionRefusal(await res.json().catch(() => null), () => {
          finishSubmissionRequest(userId, taskInstanceId);
          localStorage.removeItem(attemptKey);
        });
      }
      localStorage.removeItem(attemptKey);
      finishSubmissionRequest(userId, taskInstanceId);
      setSubmitted(true);
      toast.success("提交成功，等待成绩公布");
    } catch (err) {
      toast.error(errorText(err, "提交失败"));
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  // -------- Render: fallback (旧任务无 tag) --------
  if (fallbackReason) {
    return (
      <div className="flex h-full flex-col gap-4">
        <RunnerTopbar
          title={taskName}
          subtitle={taskSubtitle ?? "测验"}
          onBack={() => router.push("/tasks")}
        />
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-warn">
              <AlertCircle className="size-4" /> 知识点诊断暂未启用
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-ink-3">{fallbackReason}</p>
            <Button onClick={() => router.push(`/tasks/${taskInstanceId}`)}>
              返回任务详情
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // -------- Render: 完成（成绩+雷达） --------
  if (masteryReport) {
    if (submitted) {
      return (
        <div className="flex h-full flex-col gap-4">
          <RunnerTopbar
            title={taskName}
            subtitle={taskSubtitle ?? "测验"}
            onBack={() => router.push("/tasks")}
          />
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <CheckCircle className="size-4 text-success" />
                测验已提交
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <SubmissionProcessingCard
                title="测验提交"
                onBack={() => router.push("/tasks")}
                onViewGrades={() => router.push("/grades")}
              />
            </CardContent>
          </Card>
          {reportView}
        </div>
      );
    }
    const blankAtTimeUp = timedOut && nothingAnswered;
    const countdown = timeLeft !== null && timeLeft > 0 && <RunnerMetaTimer seconds={timeLeft} />;
    return (
      <div className="flex h-full flex-col gap-4">
        <RunnerTopbar
          title={taskName}
          subtitle={taskSubtitle ?? "测验"}
          onBack={() => router.push("/tasks")}
          sticky={!!countdown}
          metaSlots={countdown}
          mobileMeta={countdown}
        />
        {reportView}
        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-4">
            <p className="text-sm text-ink-3">
              {blankAtTimeUp ? (
                `时间到了，这次一题也没答，不会交上去，${handedInBefore ? "原来交的那份不受影响。" : "可以重新开始。"}`
              ) : handedInBefore ? (
                `${timedOut ? "时间到了。" : ""}你之前交过一份。这份还没交：点「提交答卷」就以这份的成绩为准，不交就还是原来那份。`
              ) : backLate ? (
                "这次的时间已经过了，作业也截止了，答过的都在。现在交按迟交算，会扣 20%。"
              ) : (
                <>查看上方诊断报告后，点击&ldquo;提交答卷&rdquo;完成本次测验。{autoHandIn && countdown && "没点的话，到时间会自动交。"}</>
              )}
              {errorMsg && <span role="alert" className="mt-1 block text-danger">{errorMsg}</span>}
            </p>
            {blankAtTimeUp ? (
              <Button variant="outline" onClick={() => void fetchNext([])} disabled={loading}>
                重新开始
              </Button>
            ) : (
              <Button onClick={finalSubmit} disabled={isSubmitting || loading}>
                {isSubmitting ? "提交中..." : "提交答卷"}
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  // -------- Render: 答题中 --------
  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-ink-4">
        正在挑选下一题...
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-sm text-danger">
        {errorMsg}
        <Button variant="outline" size="sm" onClick={() => void fetchNext([])}>
          重试
        </Button>
      </div>
    );
  }

  if (!currentQuestion) {
    return null;
  }

  return (
    <div className="flex h-full flex-col gap-3">
      <RunnerTopbar
        title={taskName}
        subtitle={taskSubtitle ?? "测验 · 自适应"}
        onBack={() => router.push("/tasks")}
        sticky
        metaSlots={timeLeft !== null && <RunnerMetaTimer seconds={Math.max(0, timeLeft)} />}
        mobileMeta={timeLeft !== null && <RunnerMetaTimer seconds={Math.max(0, timeLeft)} />}
      />
      {timeLeft !== null && timeLeft <= 0 && (
        <p role="alert" className="text-sm font-medium text-warn">
          {checking ? "时间到了，正在送出这一题，现在不能再改。" : "时间到了。这一题再留半分钟，写了的会自动送上去。"}{!isPreview && (handedInBefore ? "你之前交过一份，这份不会自动交。" : "之后自动交卷，一题都没答就不交。")}
        </p>
      )}
      {progress && (
        <Card className="py-2">
          <CardContent className="flex items-center justify-between py-2 text-[12px] text-ink-4">
            <span>
              第 {progress.answered + 1} 题（最多 {progress.maxQuestions} 题）
            </span>
            <span>已诊断 {progress.coveredKnowledgePoints} 个知识点</span>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-[15px] leading-snug">
              {currentQuestion.prompt}
            </CardTitle>
            <Badge variant="outline" className="shrink-0">
              {currentQuestion.points} 分
            </Badge>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-ink-5">
            <BookOpen className="size-3" />
            {currentQuestion.type === "single_choice" && "单选题"}
            {currentQuestion.type === "multiple_choice" && "多选题"}
            {currentQuestion.type === "true_false" && "判断题"}
            {currentQuestion.type === "short_answer" && "简答题"}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {(currentQuestion.type === "single_choice" ||
            currentQuestion.type === "true_false") && currentQuestion.options && (
            <RadioGroup
              disabled={checking}
              value={typeof currentAnswer === "string" ? currentAnswer : ""}
              onValueChange={(v) => setCurrentAnswer(v)}
            >
              {currentQuestion.options.map((o) => (
                <div key={o.label} className="flex items-center gap-2">
                  <RadioGroupItem value={o.label} id={`opt-${o.label}`} />
                  <Label htmlFor={`opt-${o.label}`} className="cursor-pointer">
                    {currentQuestion.type === "true_false" ? o.content || o.label : `${o.label}. ${o.content}`}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          )}
          {currentQuestion.type === "multiple_choice" && currentQuestion.options && (
            <div className="space-y-2">
              {currentQuestion.options.map((o) => {
                const arr = Array.isArray(currentAnswer) ? currentAnswer : [];
                const checked = arr.includes(o.label);
                return (
                  <div key={o.label} className="flex items-center gap-2">
                    <Checkbox
                      id={`mc-${o.label}`}
                      disabled={checking}
                      checked={checked}
                      onCheckedChange={(c) => {
                        if (c) setCurrentAnswer([...arr, o.label]);
                        else setCurrentAnswer(arr.filter((a) => a !== o.label));
                      }}
                    />
                    <Label htmlFor={`mc-${o.label}`} className="cursor-pointer">
                      {o.label}. {o.content}
                    </Label>
                  </div>
                );
              })}
            </div>
          )}
          {currentQuestion.type === "short_answer" && (
            <Textarea
              rows={4}
              readOnly={checking}
              maxLength={SHORT_ANSWER_MAX}
              value={typeof currentAnswer === "string" ? currentAnswer : ""}
              onChange={(e) => setCurrentAnswer(e.target.value)}
              placeholder="请输入你的答案..."
            />
          )}
          {currentQuestion.type === "short_answer" && (
            <p className="text-right text-xs text-ink-5 tabular-nums">
              {typeof currentAnswer === "string" ? currentAnswer.length : 0}/{SHORT_ANSWER_MAX} 字
            </p>
          )}
          <div className="flex justify-end">
            <Button onClick={submitAnswer} disabled={checking}>
              {checking && <Loader2 className="size-4 animate-spin" />}
              {checking ? "正在判题…" : "提交本题"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
