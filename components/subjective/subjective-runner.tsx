"use client";

import { submissionRequestId, finishSubmissionRequest, submissionRefusal } from "@/lib/utils/submission-request";
import { tellTaskChanged, type SwitchToChangedTask } from "@/lib/utils/changed-task";
import { attachmentExtensions } from "@/lib/utils/task-attachment-types";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { toast } from "sonner";
import {
  Save,
  Upload,
  X,
  FileText,
  Target,
  AlertCircle,
  Check,
  ChevronDown,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { RunnerTopbar } from "@/components/runner/runner-topbar";
import { RunnerMetaWordCount, RunnerMetaSavedChip } from "@/components/runner/runner-meta";
import { SubmissionProcessingCard } from "@/components/runner/submission-processing-card";
import { leaveTask } from "@/lib/utils/leave-task";
import { errorText } from "@/lib/utils/error-text";

// ---------- Helpers ----------

/** generateId() requires Secure Context (HTTPS) in Safari/Firefox. */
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

// ---------- Types ----------

interface ScoringCriterion {
  id: string;
  label: string;
  maxScore: number;
  description?: string;
}

interface SubjectiveTaskConfig {
  prompt: string;
  wordLimit?: number | null;
  allowAttachment?: boolean;
  maxAttachments?: number;
  scoringCriteria?: ScoringCriterion[];
  requirements?: string[];
  rubricVisible?: boolean;
  // Unit 12: 教师配置的允许附件类型（小写、不含点，如 ["pdf","jpg"]）
  allowedTypes?: string[];
  // Compat: accept wrapped format from page
  description?: string;
  allowTextAnswer?: boolean;
  allowFileUpload?: boolean;
  maxFiles?: number;
  maxFileSizeMB?: number;
}

interface SubjectiveRunnerProps {
  taskConfig: SubjectiveTaskConfig | { subjectiveConfig: SubjectiveTaskConfig };
  taskId: string;
  taskInstanceId: string;
  taskVersion?: number;
  taskName: string;
  /** 当前登录用户 ID — localStorage draft 必须 scope 到用户，避免同浏览器
   *  教师 preview / 学生切换时 draft 互串。 */
  userId: string;
  taskSubtitle?: string;
  isPreview?: boolean;
  /** 交卷时老师刚改过任务：由页面原地换成新的一版 */
  onTaskChanged?: SwitchToChangedTask;
}

interface UploadedFile {
  id: string;
  name: string;
  size: number;
  type: string;
  filePath?: string;
  uploadId?: string;
  contentType?: string;
}

// ---------- Constants ----------

const DRAFT_KEY_PREFIX = "finsim_subj_draft_";

/** 数据隔离：localStorage key 必须包含 userId 和 preview/live 维度。 */
function buildDraftKey(userId: string, isPreview: boolean, taskInstanceId: string): string {
  return `${DRAFT_KEY_PREFIX}${userId}_${isPreview ? "preview" : "live"}_${taskInstanceId}`;
}
const AUTO_SAVE_INTERVAL = 30_000;
const MAX_FILE_SIZE = 20 * 1024 * 1024;
/** 上传最多等多久：至少 2 分钟，大文件按每 2MB 再加 1 分钟（慢网络传 20MB 的扫描件也来得及） */
export function uploadTimeoutMs(bytes: number): number {
  return (2 + bytes / (2 * 1024 * 1024)) * 60 * 1000;
}
export const DEFAULT_ALLOWED_EXTENSIONS = ["pdf", "doc", "docx", "jpg", "jpeg", "png", "xlsx"];

export function normalizeAllowedTypes(input: string[] | undefined): string[] {
  if (!input || input.length === 0) return DEFAULT_ALLOWED_EXTENSIONS;
  return input
    .map((t) => t.replace(/^\./, "").toLowerCase().trim())
    .filter(Boolean);
}

// ---------- Helpers ----------

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countWords(text: string): number {
  const chineseChars = text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
  const otherWords = text
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return chineseChars.length + otherWords.length;
}

function unwrapConfig(
  taskConfig: SubjectiveRunnerProps["taskConfig"]
): SubjectiveTaskConfig {
  if ("subjectiveConfig" in taskConfig) {
    return taskConfig.subjectiveConfig;
  }
  return taskConfig;
}

// ---------- Component ----------

export function SubjectiveRunner({
  taskConfig: rawTaskConfig,
  taskId,
  taskInstanceId,
  taskVersion,
  taskName,
  userId,
  taskSubtitle,
  isPreview = false,
  onTaskChanged,
}: SubjectiveRunnerProps) {
  const router = useRouter();
  const config = useMemo(() => unwrapConfig(rawTaskConfig), [rawTaskConfig]);

  const prompt = config.prompt;
  const wordLimit = config.wordLimit ?? null;
  const allowAttachment = config.allowAttachment ?? config.allowFileUpload ?? true;
  const maxAttachments = config.maxAttachments ?? config.maxFiles ?? 5;
  // Unit 12: 优先用教师配置的 allowedTypes，否则 fallback 到默认全集
  const effectiveAllowedTypes = attachmentExtensions(normalizeAllowedTypes(config.allowedTypes));
  const scoringCriteria = config.scoringCriteria ?? [];
  const requirements = config.requirements
    ?? (config.description ? config.description.split("\n").filter(Boolean) : undefined);
  const rubricVisible = config.rubricVisible ?? (scoringCriteria.length > 0);

  // Content state
  const [content, setContent] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const saved = localStorage.getItem(buildDraftKey(userId, isPreview, taskInstanceId));
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return parsed.content || "";
      } catch {
        return "";
      }
    }
    return "";
  });

  // File state
  const [files, setFiles] = useState<UploadedFile[]>(() => {
    if (typeof window === "undefined") return [];
    const saved = localStorage.getItem(buildDraftKey(userId, isPreview, taskInstanceId));
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return parsed.files || [];
      } catch {
        return [];
      }
    }
    return [];
  });

  // UI state
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 手机上「任务信息」可收起，写答案时不用每次滑过评分标准（审计 2-1）
  const [infoOpen, setInfoOpen] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const wordCount = countWords(content);
  const isOverLimit = wordLimit !== null && wordCount > wordLimit;
  const totalMaxScore = scoringCriteria.reduce(
    (sum, c) => sum + c.maxScore,
    0
  );

  // Save draft to localStorage
  const saveDraftToStorage = useCallback(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem(
      buildDraftKey(userId, isPreview, taskInstanceId),
      JSON.stringify({ content, files })
    );
  }, [content, files, taskInstanceId, userId, isPreview]);

  // Auto-save every 30 seconds
  useEffect(() => {
    if (submitted) return;
    const timer = setInterval(() => {
      saveDraftToStorage();
      setIsSavingDraft(true);
      setTimeout(() => setIsSavingDraft(false), 1500);
    }, AUTO_SAVE_INTERVAL);
    return () => clearInterval(timer);
  }, [saveDraftToStorage, submitted]);

  // Save on content/files change
  useEffect(() => {
    saveDraftToStorage();
  }, [saveDraftToStorage]);

  // Manual save
  function handleSaveDraft() {
    saveDraftToStorage();
    setIsSavingDraft(true);
    toast.success("草稿已保存");
    setTimeout(() => setIsSavingDraft(false), 1500);
  }

  // File validation (Unit 12: 用 effectiveAllowedTypes 替代常量)
  function validateFile(file: File): string | null {
    const ext = file.name.split(".").pop()?.toLowerCase();
    if (!ext || !effectiveAllowedTypes.includes(ext)) {
      return `不支持的文件类型：${file.name}。允许的类型：${effectiveAllowedTypes.join(", ")}`;
    }
    if (file.size > MAX_FILE_SIZE) {
      return `文件过大：${file.name}（${formatFileSize(file.size)}）。最大允许 20MB`;
    }
    return null;
  }

  // Add files — upload to server
  async function handleAddFiles(fileList: FileList | null) {
    // 先抄成普通列表：选文件的框一清空，FileList 也跟着变空，后面几个文件就丢了
    const picked = Array.from(fileList ?? []);
    if (picked.length === 0 || !allowAttachment) return;
    if (isUploading) {
      toast.error("上一批附件还在上传，请等它传完再选");
      return;
    }
    setIsUploading(true);
    try {
      await uploadFiles(picked);
    } finally {
      setIsUploading(false);
    }
  }

  async function uploadFiles(picked: File[]) {
    let total = files.length;
    for (const file of picked) {
      if (total >= maxAttachments) {
        toast.error(`最多允许上传 ${maxAttachments} 个附件`);
        break;
      }
      const error = validateFile(file);
      if (error) {
        toast.error(error);
        continue;
      }

      const formData = new FormData();
      formData.append("file", file);

      // 上传时不能交卷，所以不能无限等：网络卡住就停下，让学生先把写好的文字交上
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), uploadTimeoutMs(file.size));
      try {
        const res = await fetch("/api/files/upload", {
          method: "POST",
          body: formData,
          signal: stop.signal,
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          toast.error(errData?.error?.message || `上传 ${file.name} 失败`);
          continue;
        }
        const data = await res.json();
        const uploaded = data.data;
        setFiles((prev) => [...prev, {
          id: generateId(),
          name: uploaded.fileName,
          size: uploaded.fileSize,
          type: uploaded.contentType,
          filePath: uploaded.filePath,
          uploadId: uploaded.uploadId,
          contentType: uploaded.contentType,
        }]);
        total++;
        toast.success(`已上传 ${file.name}`);
      } catch {
        toast.error(stop.signal.aborted
          ? `${file.name} 太久没传完，已停下，后面的也先不传了。可以换个网络再传，或先交文字内容`
          : `上传 ${file.name} 失败`);
        if (stop.signal.aborted) break; // 网络断着，后面的也传不完，别一直占着「提交」
      } finally {
        clearTimeout(timer);
      }
    }
  }

  // Remove file
  function handleRemoveFile(fileId: string) {
    setFiles((prev) => prev.filter((f) => f.id !== fileId));
  }

  // Drag & drop handlers
  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    handleAddFiles(e.dataTransfer.files);
  }

  // Submit
  async function handleSubmit() {
    if (submitted || isSubmitting) return;

    if (isUploading) {
      toast.error("附件还在上传，传完再提交");
      return;
    }

    // 老师中途改成不收附件：传过的留在草稿里，不跟着交
    const handInFiles = allowAttachment ? files : [];
    if ((!content.trim() || config.allowTextAnswer === false) && handInFiles.length === 0) {
      toast.error("请输入答案或上传附件");
      return;
    }

    if (isOverLimit) {
      toast.error(`字数超出限制（${wordCount}/${wordLimit}）`);
      return;
    }

    setIsSubmitting(true);

    try {
      if (isPreview) {
        setSubmitted(true);
        toast.success("预览完成：未生成学生提交记录");
        return;
      }

      const payload = {
        taskType: "subjective" as const,
        taskId,
        taskInstanceId,
        requestId: submissionRequestId(userId, taskInstanceId),
        taskVersion,
        textAnswer: config.allowTextAnswer === false ? undefined : content.trim(),
        attachments: handInFiles.filter(f => f.filePath).map(f => ({
          uploadId: f.uploadId,
          fileName: f.name,
          filePath: f.filePath!,
          fileSize: f.size,
          contentType: f.contentType || f.type,
        })),
      };

      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const refusal = await res.json().catch(() => null);
        if (await onTaskChanged?.(refusal)) {
          tellTaskChanged();
          return;
        }
        throw submissionRefusal(refusal, () => finishSubmissionRequest(userId, taskInstanceId));
      }

      finishSubmissionRequest(userId, taskInstanceId);
      setSubmitted(true);
      localStorage.removeItem(buildDraftKey(userId, isPreview, taskInstanceId));
      toast.success("提交成功，等待成绩公布");
    } catch (err) {
      toast.error(errorText(err, "提交失败，请重试"));
    } finally {
      setIsSubmitting(false);
    }
  }

  // ---------- Render: submitted ----------
  if (submitted) {
    return (
      <SubmissionProcessingCard
        title={taskName}
        label={isPreview ? "预览已完成" : undefined}
        description={
          isPreview ? "这是教师预览，不会生成学生提交或批改记录。" : undefined
        }
        onBack={() => leaveTask(router, taskInstanceId, isPreview)}
        onViewGrades={() => router.push("/grades")}
      />
    );
  }

  // ---------- Render: in progress ----------
  return (
    <div className="flex h-full flex-col gap-4">
      {/* Top bar */}
      <RunnerTopbar
        onBack={() => leaveTask(router, taskInstanceId, isPreview)}
        title={taskName}
        subtitle={taskSubtitle ?? "主观题"}
        sticky
        mobileMeta={<span className="fs-num text-[11px] text-white/70">{wordCount} 字</span>}
        metaSlots={
          <>
            <RunnerMetaSavedChip saving={isSavingDraft} />
            <RunnerMetaWordCount count={wordCount} limit={wordLimit} />
          </>
        }
        actions={[
          {
            label: "存草稿",
            onClick: handleSaveDraft,
            icon: Save,
            variant: "secondary",
          },
          {
            label: isPreview ? "完成预览" : "提交",
            onClick: handleSubmit,
            icon: Check,
            variant: "primary",
            loading: isSubmitting,
            loadingLabel: isPreview ? "处理中..." : "提交中...",
            disabled: isSubmitting || isUploading || isOverLimit,
          },
        ]}
      />

      {/* 手机上上下排、整页滚动；只有 md 以上左右分栏才限制高度（以前手机上也限高，评分标准压在答题框上，审计 2-1） */}
      <div className="flex flex-1 flex-col gap-4 md:flex-row md:overflow-hidden">
        {/* Left panel - Task info (md+ 1/3；手机端置顶，可收起) */}
        <div className="w-full md:w-1/3 md:min-w-[280px]">
          <Card className="md:h-full">
            <CardHeader>
              <CardTitle className="text-base">
                <button
                  type="button"
                  onClick={() => setInfoOpen(!infoOpen)}
                  aria-expanded={infoOpen}
                  className="flex w-full items-center gap-2 text-left md:pointer-events-none"
                >
                  <Target className="size-4" />
                  任务信息
                  <span className="ml-auto flex items-center gap-1 text-xs font-normal text-muted-foreground md:hidden">
                    {infoOpen ? "收起" : "展开题目和评分标准"}
                    <ChevronDown className={`size-4 transition-transform ${infoOpen ? "rotate-180" : ""}`} />
                  </span>
                </button>
              </CardTitle>
            </CardHeader>
            <CardContent className={infoOpen ? undefined : "hidden md:block"}>
              <ScrollArea className="md:h-[calc(100vh-280px)]">
                <div className="space-y-4">
                  {/* Prompt */}
                  <div>
                    <h4 className="mb-2 text-sm font-medium">题目要求</h4>
                    <p className="text-muted-foreground whitespace-pre-wrap text-sm">
                      {prompt}
                    </p>
                  </div>

                  {/* Requirements */}
                  {requirements && requirements.length > 0 && (
                    <div>
                      <h4 className="mb-2 text-sm font-medium">作答要求</h4>
                      <ul className="text-muted-foreground space-y-1 text-sm">
                        {requirements.map((req, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="text-primary mt-1 shrink-0">
                              -
                            </span>
                            <span>{req}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Word limit info */}
                  {wordLimit !== null && (
                    <div className="flex items-center gap-2 text-sm">
                      <AlertCircle className="text-muted-foreground size-4" />
                      <span className="text-muted-foreground">
                        字数限制：{wordLimit} 字
                      </span>
                    </div>
                  )}

                  {/* Scoring criteria */}
                  {rubricVisible && scoringCriteria.length > 0 && (
                    <>
                      <Separator />
                      <div>
                        <h4 className="mb-2 text-sm font-medium">
                          评分标准（满分 {totalMaxScore} 分）
                        </h4>
                        <div className="space-y-2">
                          {scoringCriteria.map((c) => (
                            <div
                              key={c.id}
                              className="rounded-md border p-2 text-sm"
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-medium">{c.label}</span>
                                <Badge variant="secondary">
                                  {c.maxScore} 分
                                </Badge>
                              </div>
                              {c.description && (
                                <p className="text-muted-foreground mt-1 text-xs">
                                  {c.description}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </ScrollArea>
            </CardContent>
          </Card>
        </div>

        {/* Right panel - Editor (2/3) */}
        <div className="flex flex-1 flex-col gap-4">
          {/* Text editor */}
          {config.allowTextAnswer !== false && <Card className="flex flex-1 flex-col">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileText className="size-4" />
                  作答区域
                </CardTitle>
                <div className="flex items-center gap-2">
                  {isSavingDraft && (
                    <span className="text-muted-foreground text-xs">
                      已保存在这台设备
                    </span>
                  )}
                  <Badge variant={isOverLimit ? "destructive" : "secondary"}>
                    {wordCount}
                    {wordLimit !== null && ` / ${wordLimit}`} 字
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <Separator />
            <CardContent className="flex-1 p-4">
              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="请在此输入你的答案..."
                className="h-full min-h-[300px] resize-none"
              />
            </CardContent>
          </Card>

          }

          {/* File upload area */}
          {allowAttachment && (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Upload className="size-4" />
                    附件上传
                  </CardTitle>
                  <span className="text-muted-foreground text-xs">
                    {files.length}/{maxAttachments} 个文件 | 支持：
                    {effectiveAllowedTypes.join(", ")} | 单文件最大 20MB
                  </span>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {/* Drop zone */}
                  <div
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 transition-colors ${
                      isDragging
                        ? "border-primary bg-primary/5"
                        : "border-muted-foreground/25 hover:border-muted-foreground/50"
                    } ${files.length >= maxAttachments || isUploading ? "pointer-events-none opacity-50" : ""}`}
                  >
                    <Upload className="text-muted-foreground mb-2 size-8" />
                    <p className="text-muted-foreground text-sm">
                      {isUploading ? "正在上传，请稍等…" : "拖拽文件至此处，或点击选择文件"}
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      multiple
                      accept={effectiveAllowedTypes.map((e) => `.${e}`).join(",")}
                      onChange={(e) => {
                        handleAddFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </div>

                  {/* File list */}
                  {files.length > 0 && (
                    <div className="space-y-2">
                      {files.map((file) => (
                        <div
                          key={file.id}
                          className="flex items-center justify-between rounded-md border p-2"
                        >
                          <div className="flex items-center gap-2">
                            <FileText className="text-muted-foreground size-4" />
                            <span className="text-sm">{file.name}</span>
                            <span className="text-muted-foreground text-xs">
                              ({formatFileSize(file.size)})
                            </span>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            onClick={() => handleRemoveFile(file.id)}
                          >
                            <X className="size-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

    </div>
  );
}
