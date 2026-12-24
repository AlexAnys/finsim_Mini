import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { isBadRequestBody, recordBlocked, recordServerFailure, type FailureContext } from "@/lib/services/server-failure-log";

export function success<T>(data: T, status = 200) {
  return NextResponse.json({ success: true, data }, { status });
}

export function created<T>(data: T) {
  return success(data, 201);
}

export function error(code: string, message: string, status = 400, details?: unknown) {
  return NextResponse.json(
    { success: false, error: { code, message, details } },
    { status }
  );
}

export function unauthorized(message = "请先登录") {
  return error("UNAUTHORIZED", message, 401);
}

export function forbidden(message = "权限不足") {
  return error("FORBIDDEN", message, 403);
}

export function notFound(message = "资源不存在") {
  return error("NOT_FOUND", message, 404);
}

export function validationError(message: string, details?: unknown) {
  return error("VALIDATION_ERROR", message, 400, details);
}

// Phase3-B: 上传 / 校验失败但需要前端按 error.code 分支提示时用此 helper。
export function validationErrorWithCode(code: string, message: string, status = 400) {
  return error(code, message, status);
}

export function serverError(message = "服务器内部错误") {
  return error("INTERNAL_ERROR", message, 500);
}

/** by：是谁遇到的、哪个功能；学生和老师共用的接口要传，出错时才说得对是哪个功能坏了 */
export function handleServiceError(err: unknown, by?: FailureContext) {
  const response = toErrorResponse(err, by);
  // 被预期内的提示挡住（4xx）：不算坏了，记下来给功能评审看哪个提示反复挡人
  if (err instanceof Error && response.status >= 400 && response.status < 500) recordBlocked(err.message, by);
  return response;
}

function toErrorResponse(err: unknown, by?: FailureContext) {
  if (isBadRequestBody(err)) return validationError("请求内容格式不对，请刷新页面后重试");

  // Prisma 外键约束失败（P2003）：此前落到 default → 裸 500。映射为带 code 的中文兜底，
  // 便于前端按 code 分支提示。课程归档方案下含内容章节走 Cascade 已不再触发，但其余写路径
  // 仍可能命中（兜底防御）。
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === "P2003"
  ) {
    return error(
      "FK_CONSTRAINT_FAILED",
      "操作失败：存在关联数据，请先处理相关内容后再试",
      409,
    );
  }

  // 唯一约束（P2002）：两个人同时加、或重复提交，同一个位置已经有了。
  // 照旧记进故障记录：每次都撞上，就是程序给错了序号，得有人去修
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    recordServerFailure(err, by);
    return error("ALREADY_EXISTS", "这一项已经添加过了，请刷新页面看看", 409);
  }

  if (err instanceof Error) {
    if (err.message.startsWith("AI_PROVIDER_NOT_CONFIGURED")) {
      recordServerFailure(err, by);
      return error("AI_NOT_CONFIGURED", "AI 服务未配置", 500);
    }

    // 题目快照里少了一道题：是我们的错，照样记下来去修，只是话要说清楚
    if (err.message === "QUESTION_NOT_FOUND") {
      recordServerFailure(err, by);
      return error("QUESTION_NOT_FOUND", "找不到这道题，请刷新页面后继续作答", 500);
    }

    const aiProviderError = getAIProviderError(err);
    if (aiProviderError) {
      return error(
        aiProviderError.code,
        aiProviderError.message,
        aiProviderError.status,
        aiProviderError.details,
      );
    }

    if (err.message === "AI_TIMEOUT") return error("AI_TIMEOUT", "AI 处理超时，请稍后重试", 504);
    if (err.message === "AI_EMPTY_RESPONSE" || err.message === "AI_GENERATE_FAILED") return error(err.message, "AI 这次没有给出内容，请再试一次", 502);
    const rosterErrors: Record<string, [string, number]> = {
      ROSTER_STUDENT_MISMATCH: ["所选学生的班级已变化，请刷新名单后重新选择", 409],
      ROSTER_PREVIEW_STALE: ["名单、分组或学习情况已变化，请重新预览", 409],
      ROSTER_CONCURRENT_CHANGE: ["其他操作正在修改名单，请稍后重新预览", 409],
      ROSTER_INVALID_INPUT: ["请选择有效的班级、学生和目标小组", 400],
      ROSTER_BLOCKED: ["有测验已开始但未提交，请先完成或关闭对应任务，再重新预览", 409],
      ROSTER_FILE_TOO_LARGE: ["名单文件不能超过 2 MB", 413],
      ROSTER_FILE_TYPE: ["请上传 Excel（xlsx、xls）或 CSV 名单", 400],
      ROSTER_EMPTY: ["名单为空，请填写学生信息后上传", 400],
      ROSTER_FILE_INVALID: ["无法读取名单，请检查文件格式后重新上传", 400],
      ROSTER_TOO_MANY_ROWS: ["每次最多导入 200 行，请拆分名单后上传", 400],
      ROSTER_HEADERS_INVALID: ["请检查表头：须有姓名、邮箱，列名不能重复；可下载模板核对", 400],
      ROSTER_PREVIEW_CHANGED: ["文件或导入设置已变化，请重新预览后确认", 409],
    };
    if (rosterErrors[err.message]) {
      const [message, status] = rosterErrors[err.message];
      return error(err.message, message, status);
    }
    if (err.message === "AI_EVIDENCE_INVALID") return error("AI_EVIDENCE_INVALID", "AI 返回的评分证据不完整，请重试或人工批改", 502);
    if (err.message === "AI_PROVIDER_MODEL_MISMATCH") return error("AI_PROVIDER_MODEL_MISMATCH", "所选模型与服务商不匹配", 400);
    const inputErrors: Record<string, string> = {
      TASK_VERSION_CHANGED: "题目已更新，请刷新任务后重新作答；原草稿仍保留",
      SUBMISSION_REQUEST_CONFLICT: "上次交的那份已被老师删除，请刷新页面后重新提交",
      QUIZ_ATTEMPT_REQUIRED: "请从任务页面开始本次测验",
      QUIZ_ATTEMPT_NOT_FOUND: "本次测验不存在，请重新开始",
      QUIZ_ATTEMPT_INCOMPLETE: "请先完成本次测验再提交",
      QUIZ_ATTEMPT_COMPLETE: "本次测验已结束",
      QUIZ_ANSWERS_INVALID: "答案与本次题目不匹配，请刷新任务检查",
      SUBMISSION_CONTENT_REQUIRED: "请输入答案或上传附件",
      ATTACHMENT_FORBIDDEN: "附件不属于当前用户，请重新上传",
      ATTACHMENT_TYPE_NOT_ALLOWED: "附件类型不在本任务允许范围内",
      MODE_NOT_ADAPTIVE: "本测验不允许逐题查询答案",
      ASYNC_JOB_LEASE_LOST: "任务状态已更新，旧结果已停止写入",
    };
    if (inputErrors[err.message]) return error(err.message, inputErrors[err.message], err.message === "ATTACHMENT_FORBIDDEN" ? 403 : 409);
    switch (err.message) {
      case "FORBIDDEN":
        return forbidden();
      case "COURSE_ACCESS_DENIED":
        return error("COURSE_ACCESS_DENIED", "你不在该课程的班级，无法关联此课程", 403);
      case "COURSE_NOT_FOUND":
        return notFound("课程不存在");
      case "CLASS_NOT_FOUND":
        return notFound("班级不存在");
      case "CLASS_NAME_EXISTS":
        return error("CLASS_NAME_EXISTS", "班级名称已存在", 409);
      case "USER_NOT_FOUND":
        return notFound("用户不存在");
      case "ANNOUNCEMENT_NOT_FOUND":
        return notFound("公告不存在，可能已经删掉了");
      case "CHAPTER_NOT_FOUND":
        return notFound("章节不存在");
      case "SECTION_NOT_FOUND":
        return notFound("小节不存在");
      case "BLOCK_NOT_FOUND":
        return notFound("内容块不存在");
      case "SECTION_PARENT_MISMATCH":
        return error("SECTION_PARENT_MISMATCH", "小节与章节/课程关系不匹配", 400);
      case "EMPTY_PATCH":
        return error("EMPTY_PATCH", "请至少提供一个可更新字段", 400);
      case "NOT_A_TEACHER":
        return error("NOT_A_TEACHER", "该用户不是教师", 400);
      case "ALREADY_OWNER":
        return error("ALREADY_OWNER", "该用户已是课程创建者", 400);
      case "MUST_KEEP_AT_LEAST_ONE_CLASS":
        return error("MUST_KEEP_AT_LEAST_ONE_CLASS", "必须至少保留 1 个班级关联", 400);
      case "EMPTY_COURSE_LIST":
        return error("EMPTY_COURSE_LIST", "请至少选择一门课程", 400);
      case "TASK_INSTANCE_NOT_FOUND":
      case "INSTANCE_NOT_FOUND":
        return notFound("任务不存在");
      case "TASK_INSTANCE_SCOPE_MISMATCH":
        return error("TASK_INSTANCE_SCOPE_MISMATCH", "任务与当前课程/章节/小节不匹配", 400);
      case "TASK_TYPE_MISMATCH":
        return error("TASK_TYPE_MISMATCH", "任务类型不匹配，无法修改", 400);
      case "TASK_NOT_FOUND":
        return notFound("任务不存在");
      case "TASK_INSTANCE_CHANGED":
        return error("TASK_INSTANCE_CHANGED", "这个任务刚被改过，请刷新后再保存", 409);
      case "TASK_INSTANCE_HAS_OLD_HAND_INS":
        return error("TASK_INSTANCE_HAS_OLD_HAND_INS", "这个班有 9 月 9 日以前交的作业，改内容会影响它们的回看和重批，所以不能改了。要改请新建一个任务", 409);
      case "TASK_RUBRIC_REQUIRED":
        return error("TASK_RUBRIC_REQUIRED", "请至少添加一项有效评分标准（名称不能为空、分值须大于 0）；还没发布的可以先保存草稿", 400);
      case "QUIZ_QUESTION_INCOMPLETE":
        return error("QUIZ_QUESTION_INCOMPLETE", "有题目还没写全：每道题都要有题干，选择题、判断题至少两个选项，并选好正确答案", 400);
      case "TASK_CONFIG_INCOMPLETE":
        return error("TASK_CONFIG_INCOMPLETE", "任务还没设置完整，学生没法做：测验至少要有一道题；主观题要有题面，并且能写文字或交附件", 400);
      case "TASK_SCOPE_MISMATCH":
        return error("TASK_SCOPE_MISMATCH", "任务不属于当前课程范围", 400);
      case "TASK_BUILD_DRAFT_NOT_FOUND":
        return notFound("任务草稿不存在");
      case "TASK_BUILD_DRAFT_SCOPE_MISMATCH":
        return error("TASK_BUILD_DRAFT_SCOPE_MISMATCH", "任务草稿不属于当前课程", 400);
      case "TASK_BUILD_DRAFT_NOT_READY_FOR_APPROVAL":
        return error(
          "TASK_BUILD_DRAFT_NOT_READY_FOR_APPROVAL",
          "只有 AI 已就绪（ready 状态）的草稿可以批准",
          400,
        );
      case "TASK_BUILD_DRAFT_NOT_APPROVED_FOR_PUBLISH":
        return error(
          "TASK_BUILD_DRAFT_NOT_APPROVED_FOR_PUBLISH",
          "草稿尚未审核通过，请先在审核页批准 AI 原稿",
          400,
        );
      case "TASK_BUILD_DRAFT_NOT_FOUND_OR_PUBLISHED":
        return error(
          "TASK_BUILD_DRAFT_NOT_FOUND_OR_PUBLISHED",
          "任务草稿不存在或已发布，请刷新课程页",
          400,
        );
      case "SUBMISSION_NOT_FOUND":
        return notFound("提交不存在");
      case "FILE_NOT_FOUND":
        return notFound("文件不存在");
      case "TASK_POST_NOT_FOUND":
        return notFound("讨论不存在");
      case "GROUP_NOT_FOUND":
        return notFound("分组不存在");
      case "GROUP_MEMBER_CLASS_MISMATCH":
        return error("GROUP_MEMBER_CLASS_MISMATCH", "分组成员必须是本班学生", 400);
      case "SUBMISSION_NOT_GRADED":
        return error("SUBMISSION_NOT_GRADED", "提交尚未完成评估，无法公布", 400);
      case "SUBMISSION_GRADING_IN_PROGRESS":
        return error("SUBMISSION_GRADING_IN_PROGRESS", "AI 正在批改这份提交，等批改完成后再评分", 409);
      case "SUBMISSION_STATUS_CHANGED":
        return error("SUBMISSION_STATUS_CHANGED", "这份提交的处理状态刚变了，请重新载入核对后再保存", 409);
      case "SUBMISSION_NEEDS_REVIEW":
        return error("SUBMISSION_NEEDS_REVIEW", "这份作答的对话记录需要老师先复核评分，复核后才能公布", 400);
      case "SUBMISSION_RETRY_NOT_ALLOWED":
        return error("SUBMISSION_RETRY_NOT_ALLOWED", "只有未出分或批改失败的提交可以重新批改", 400);
      case "MISSING_SIMULATION_DATA":
        return error("MISSING_SIMULATION_DATA", "无法批改：缺少模拟对话数据", 400);
      case "MISSING_QUIZ_DATA":
        return error("MISSING_QUIZ_DATA", "无法批改：缺少测验作答数据", 400);
      case "MISSING_SUBJECTIVE_DATA":
        return error("MISSING_SUBJECTIVE_DATA", "无法批改：缺少主观题作答数据", 400);
      case "JOB_NOT_FOUND":
        return notFound("导入任务不存在");
      case "ASYNC_JOB_NOT_FOUND":
        return notFound("异步任务不存在");
      case "ASYNC_JOB_IN_PROGRESS":
        return error("ASYNC_JOB_IN_PROGRESS", "任务正在处理中，请稍后查看", 400);
      case "ASYNC_JOB_MAX_ATTEMPTS":
        return error("ASYNC_JOB_MAX_ATTEMPTS", "任务已达到最大重试次数", 400);
      case "ASYNC_JOB_HANDLER_NOT_IMPLEMENTED":
        return error("ASYNC_JOB_HANDLER_NOT_IMPLEMENTED", "该异步任务类型尚未接入处理器", 500);
      case "TASK_NOT_PUBLISHED":
        return error("TASK_NOT_PUBLISHED", "任务尚未发布", 400);
      case "TASK_OVERDUE":
        return error("TASK_OVERDUE", "任务已过期", 400);
      case "INVALID_TEACHING_RUBRIC":
        return error("INVALID_TEACHING_RUBRIC", "新教学模式的逐点评分写法不对：每行写成「N分｜行为」，各行分数加起来等于这个维度的满分，最多 8 行", 400);
      case "INVALID_TEACHING_PLAN":
        return error("INVALID_TEACHING_PLAN", "新教学模式的账本和消费卡对不上：请核对对话分工、账本金额和卡片的目标与项数后再发布", 400);
      case "ASSESSMENT_NO_HINTS":
        return error("ASSESSMENT_NO_HINTS", "这是考核任务，作答期间不能使用学习伙伴", 403);
      case "CARD_ITEMS_INVALID":
        return error("CARD_ITEMS_INVALID", "请按任务要求核对消费项数、类别和调整金额，草稿已保留", 400);
      case "MAX_ATTEMPTS_REACHED":
        return error("MAX_ATTEMPTS_REACHED", "已达到最大提交次数", 400);
      case "INVALID_STATUS":
        return error("INVALID_STATUS", "任务状态不正确", 400);
      case "TASK_INSTANCE_NOT_DELETABLE":
        return error("TASK_INSTANCE_NOT_DELETABLE", "只有未发布或已关闭的任务可以删除，请先关闭", 400);
      case "TASK_INSTANCE_NOT_REOPENABLE":
        return error("TASK_INSTANCE_NOT_REOPENABLE", "只有已关闭的任务可以重新开放", 400);
      case "TASK_INSTANCE_NOT_CLOSEABLE":
        return error("TASK_INSTANCE_NOT_CLOSEABLE", "只有已发布的任务可以关闭", 400);
      case "TASK_INSTANCE_NOT_REMINDABLE":
        return error("TASK_INSTANCE_NOT_REMINDABLE", "只有进行中的任务可以催交", 400);
      case "INSTANCE_HAS_SUBMISSIONS":
        return error("INSTANCE_HAS_SUBMISSIONS", "这个任务已有学生提交，无法删除", 400);
      case "TASK_INSTANCE_DRAFT_NOT_VISIBLE":
        return error("TASK_INSTANCE_DRAFT_NOT_VISIBLE", "任务尚未开放", 403);
      case "TASK_INSTANCE_CLOSED":
        return error("TASK_INSTANCE_CLOSED", "老师已经关闭了这个任务，不能再作答或提交了", 403);
      case "TASK_INSTANCE_CLOSED_NO_SUBMISSION":
        return error("TASK_INSTANCE_CLOSED_NO_SUBMISSION", "任务已结束，且未提交过作答", 403);
      case "TASK_HAS_INSTANCES":
        return error(
          "TASK_HAS_INSTANCES",
          "这个任务已发布到班级，无法删除。请先在「任务 › 已发布的任务」里删除后再试。",
          400,
        );
      case "TASK_ALREADY_PUBLISHED":
        return error("TASK_ALREADY_PUBLISHED", "这个任务刚刚发布到了班级，请刷新页面再改。发布以后不能再从 PDF 导入题目，可以手动添加。", 400);
      case "COURSE_HAS_INSTANCES":
        return error(
          "COURSE_HAS_INSTANCES",
          "该课程下仍有已发布的任务，无法删除。请先关闭并删除这些任务后再试。",
          400,
        );
      case "COURSE_HAS_CHAPTERS":
        return error(
          "COURSE_HAS_CHAPTERS",
          "该课程下仍有章节内容，无法删除。请先清空所有章节后再试。",
          400,
        );
      case "PURGE_TITLE_MISMATCH":
        return error("PURGE_TITLE_MISMATCH", "课程名称输入不一致，已取消彻底删除", 400);
      case "COURSE_ARCHIVED":
        return error("COURSE_ARCHIVED", "该课程已删除（在回收站中），请先恢复后再操作", 409);
      case "SUBMISSION_NOT_GRADED_YET":
        return error("SUBMISSION_NOT_GRADED_YET", "该提交尚未批改，无法撤销", 400);
      case "STUDY_BUDDY_POST_NOT_FOUND":
        return notFound("这条提问不存在");
      case "KNOWLEDGE_SOURCE_OWNER_REQUIRES_CONFIRM":
        return error(
          "KNOWLEDGE_SOURCE_OWNER_REQUIRES_CONFIRM",
          "这是其他老师上传的素材，请确认后再删除",
          400,
        );
      case "FEEDBACK_CONTENT_EMPTY":
        return error("FEEDBACK_CONTENT_EMPTY", "请填写反馈内容", 400);
      case "FEEDBACK_RATE_LIMITED":
        return error("FEEDBACK_RATE_LIMITED", "反馈提交过于频繁，请稍后再试", 429);
      case "FEEDBACK_NOT_FOUND":
        return notFound("反馈不存在");
      case "RATE_LIMIT_EXCEEDED":
        return NextResponse.json(
          { success: false, error: { code: "RATE_LIMIT", message: "请求频率超限，请稍后再试" } },
          { status: 429 }
        );
      case "AI_FEATURE_COOLDOWN":
        return error("AI_FEATURE_COOLDOWN", "请稍后再试（60 秒内仅可重新生成 1 次）", 429);
      case "AI_PROVIDER_NOT_CONFIGURED":
        return error("AI_NOT_CONFIGURED", "AI 服务未配置", 500);
      case "AI_PROVIDER_NOT_FOUND":
        return error("AI_PROVIDER_NOT_FOUND", "AI 服务商未配置", 404);
      case "KNOWLEDGE_SOURCE_NOT_FOUND":
        return notFound("课程素材不存在");
      case "KNOWLEDGE_SOURCE_NOT_RETRYABLE":
        return error("KNOWLEDGE_SOURCE_NOT_RETRYABLE", "该素材当前状态无法重新解析", 400);
      case "KNOWLEDGE_SOURCE_EMPTY":
        return error("KNOWLEDGE_SOURCE_EMPTY", "无法从课程素材中提取文本内容", 400);
      case "KNOWLEDGE_SOURCE_UNREADABLE":
      case "DOCUMENT_OCR_REQUIRED":
        return error(
          "DOCUMENT_OCR_REQUIRED",
          "文件里的字读不出来（多半是扫描件或照片）。文件已保留，请换成文字能复制的 PDF、Word 或 TXT 再传。",
          400,
        );
      case "NO_GRADED_SUBMISSIONS":
        return error("NO_GRADED_SUBMISSIONS", "暂无已批改的提交，无法生成洞察", 400);
      case "NO_CONCEPT_TAGS":
        return error("NO_CONCEPT_TAGS", "已批改的提交均未生成概念标签，请等待新批改完成", 400);
      case "NO_POSTS_TO_SUMMARIZE":
        return error("NO_POSTS_TO_SUMMARIZE", "暂无可总结的讨论帖，先发布一些再试", 400);
      case "WORK_ASSISTANT_EMPTY_INPUT":
        return error("WORK_ASSISTANT_EMPTY_INPUT", "请输入需要 AI 协助的内容", 400);
      case "CLASS_COURSE_MISMATCH":
        return error("CLASS_COURSE_MISMATCH", "班级不属于该课程", 400);
      case "CHAPTER_COURSE_MISMATCH":
        return error("CHAPTER_COURSE_MISMATCH", "章节不属于该课程", 400);
      case "TASK_INSTANCE_REQUIRED":
        return error("TASK_INSTANCE_REQUIRED", "必须指定任务", 400);
      case "AGGREGATE_TOO_FREQUENT":
        return error("AGGREGATE_TOO_FREQUENT", "聚合操作过于频繁，请稍后再试", 429);
      case "AGGREGATE_IN_PROGRESS":
        return error("AGGREGATE_IN_PROGRESS", "聚合任务正在进行，请稍后再试", 429);
      case "AI_TOOL_NOT_FOUND":
        return error("AI_TOOL_NOT_FOUND", "AI 工具不存在", 404);
      case "INPUT_TOO_LARGE":
        return error("INPUT_TOO_LARGE", "输入内容超出长度限制", 400);
      default:
        console.error("Service error:", err);
        recordServerFailure(err, by);
        return serverError();
    }
  }
  console.error("Unknown error:", err);
  recordServerFailure(err, by);
  return serverError();
}

function getAIProviderError(err: Error) {
  const maybe = err as Error & {
    name?: string;
    statusCode?: number;
    data?: {
      error?: {
        code?: string;
        type?: string;
        message?: string;
      };
    };
  };
  if (maybe.name !== "AI_APICallError" && typeof maybe.statusCode !== "number") {
    return null;
  }

  const statusCode = maybe.statusCode || 502;
  const providerCode = maybe.data?.error?.code || "";
  const providerType = maybe.data?.error?.type || "";
  const providerMessage = maybe.data?.error?.message || maybe.message;
  const lowerMessage = providerMessage.toLowerCase();
  const isInsufficientBalance =
    statusCode === 402 ||
    providerCode === "402" ||
    providerType.includes("insufficient") ||
    lowerMessage.includes("insufficient account balance");

  if (isInsufficientBalance) {
    return {
      code: "AI_PROVIDER_QUOTA_EXCEEDED",
      message: "AI 服务额度不足，请检查当前模型账号余额或切换备用模型后重试",
      status: 402,
      details: { statusCode, providerCode, providerType },
    };
  }

  return {
    code: "AI_PROVIDER_ERROR",
    message: "AI 服务暂时不可用，请稍后重试",
    status: statusCode >= 400 && statusCode < 500 ? 502 : 503,
    details: { statusCode, providerCode, providerType },
  };
}
