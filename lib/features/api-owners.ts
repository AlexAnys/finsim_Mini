import { FEATURE_CATALOG, getCatalogFeature, matchRoute, type CatalogKey } from "@/lib/features/catalog";

/**
 * 每个接口归哪个功能：接口出了意外错误，靠它说出「哪个功能坏了」，而不是一串地址。
 *
 * tests/api-owners.test.ts 会逐个核对 app/api 下的接口：新加的接口没写归属就通不过，
 * 所以目录里影响学生和老师的功能，接口坏了都有人知道。一个接口给几个功能用时，归到最主要的那个。
 */

/** 不在功能目录里、但坏了会影响人的 */
export const SYSTEM_FEATURES = {
  login: "登录",
  register: "注册",
  submit: "学生交卷",
  task_answer: "学生答题页",
  stats: "统计数字",
  background_jobs: "后台定时任务",
  usage_records: "使用记录",
  unknown: "没认出来的功能",
} as const;
export type SystemFeature = keyof typeof SYSTEM_FEATURES;
export type FailureOwner = CatalogKey | SystemFeature;

/** 学生和老师共用的接口，按是谁遇到的分开写；不知道是谁时算学生的 */
type RouteOwner = FailureOwner | { student: FailureOwner; teacher: FailureOwner };

export const API_OWNERS: Readonly<Record<string, RouteOwner>> = {
  // 登录、注册、账号
  "/api/auth/[...nextauth]": "login",
  "/api/auth/register": "register",
  "/api/classes": "register",
  "/api/users/me": "account_settings",
  "/api/users/me/password": "account_settings",

  // 学生作答和成绩
  "/api/ai/chat": "simulation",
  "/api/ai/evaluate": "simulation",
  "/api/ai/speech-to-text": "simulation",
  "/api/lms/tasks/[id]/adaptive-quiz/next": "quiz",
  "/api/lms/quiz-questions/[id]/check": "quiz",
  "/api/files/upload": "subjective",
  "/api/files/[...path]": "subjective",
  "/api/submissions": { student: "student_grades", teacher: "grading" }, // 交卷（POST）在接口里写明是 submit
  "/api/submissions/[id]": { student: "student_grades", teacher: "grading" },
  "/api/lms/dashboard/summary": { student: "student_dashboard", teacher: "teacher_dashboard" },
  "/api/lms/task-posts": "student_tasks",

  // 学习伙伴
  "/api/study-buddy/posts": "study_buddy",
  "/api/study-buddy/posts/[id]": "study_buddy",
  "/api/ai/study-buddy/reply": "study_buddy",
  "/api/ai/study-buddy/summary": "course_buddy_questions",
  "/api/lms/study-buddy/analytics": "course_buddy_questions",
  "/api/teacher/study-buddy/posts": "student_questions",

  // 批改与公布
  "/api/submissions/[id]/grade": "grading",
  "/api/submissions/[id]/ungrade": "grading",
  "/api/submissions/[id]/retry-grade": "grading",
  "/api/submissions/[id]/release": "grading",
  "/api/submissions/[id]/restore": "grading",
  "/api/submissions/batch": "grading",
  "/api/submissions/batch-release": "review_release",
  "/api/lms/dashboard/unreleased": "review_release",
  "/api/lms/task-instances/[id]/release-config": "grading",

  // 统计和洞察
  "/api/lms/analytics-v2/diagnosis": "analytics_insights",
  "/api/lms/analytics-v2/drilldown": "analytics_insights",
  "/api/lms/analytics-v2/recompute": "analytics_insights",
  "/api/lms/analytics-v2/scope-insights": "analytics_insights",
  "/api/lms/task-instances/[id]/insights": "task_analytics",
  "/api/lms/task-instances/[id]/objective-stats": "task_analytics",
  "/api/lms/task-instances/[id]/insights/aggregate": "task_ai_insights",
  "/api/lms/weekly-insight": "weekly_insight",
  "/api/lms/ai-usage": "ai_workbench",

  // 课程、班级、课表、公告
  "/api/lms/courses": { student: "student_courses", teacher: "teacher_courses" },
  "/api/lms/courses/archived": "teacher_courses",
  "/api/lms/courses/batch-semester": "teacher_courses",
  "/api/lms/courses/[id]": { student: "student_course_content", teacher: "course_structure" },
  "/api/lms/courses/[id]/classes": "course_structure",
  "/api/lms/courses/[id]/teachers": "course_structure",
  "/api/lms/courses/[id]/purge": "teacher_courses",
  "/api/lms/courses/[id]/restore": "teacher_courses",
  "/api/lms/courses/[id]/outline-apply": "course_context",
  "/api/lms/courses/[id]/outline-import": "course_context",
  "/api/lms/course-knowledge-sources": "course_context",
  "/api/lms/course-knowledge-sources/[id]": "course_context",
  "/api/lms/course-knowledge-sources/[id]/retry": "course_context",
  "/api/lms/chapters": "course_structure",
  "/api/lms/chapters/[id]": "course_structure",
  "/api/lms/sections": "course_structure",
  "/api/lms/sections/[id]": "course_structure",
  "/api/lms/content-blocks": "course_structure",
  "/api/lms/content-blocks/reorder": "course_structure",
  "/api/lms/content-blocks/[id]": "course_structure",
  "/api/lms/content-blocks/[id]/markdown": "course_structure",
  "/api/lms/classes": "groups",
  "/api/lms/classes/[id]/import": "groups",
  "/api/lms/classes/[id]/members": "groups",
  "/api/lms/classes/[id]/roster": "groups",
  "/api/groups": "groups",
  "/api/groups/[id]": "groups",
  "/api/lms/schedule-slots": { student: "student_schedule", teacher: "teacher_schedule" },
  "/api/lms/schedule-slots/[id]": "teacher_schedule",
  "/api/lms/announcements": { student: "student_course_announcements", teacher: "announcements" },

  // 建任务、发布、催交
  "/api/tasks": "task_wizard",
  "/api/tasks/[id]": { student: "task_answer", teacher: "task_editor" },
  "/api/lms/tasks/[id]/tag-questions": "task_editor",
  "/api/lms/task-instances": { student: "student_tasks", teacher: "teacher_tasks" },
  "/api/lms/task-instances/with-task": "publish_task",
  "/api/lms/task-instances/[id]": { student: "task_answer", teacher: "task_overview" },
  "/api/lms/task-instances/[id]/publish": "publish_task",
  "/api/lms/task-instances/[id]/close": "task_overview",
  "/api/lms/task-instances/[id]/reopen": "task_overview",
  "/api/lms/task-instances/[id]/snapshot": "task_overview",
  "/api/lms/task-instances/[id]/remind": "remind",

  // AI 出题、导入、备课工具
  "/api/ai/task-draft/from-context": "ai_task_draft",
  "/api/ai/task-draft/quiz": "ai_task_draft",
  "/api/ai/task-draft/subjective": "ai_task_draft",
  "/api/lms/task-build-drafts": "ai_task_draft",
  "/api/lms/task-build-drafts/[id]": "ai_task_draft",
  "/api/lms/task-build-drafts/[id]/approve": "ai_task_draft",
  "/api/import-jobs": "task_editor", // 只往一个测验里导题（必须带 taskId），入口在任务编辑页；课程资料走 course-knowledge-sources
  "/api/import-jobs/[id]": "task_editor",
  "/api/ai/question-bank": "ai_prep_tools",
  "/api/ai/work-assistant": "ai_prep_tools",
  "/api/async-jobs/[id]": "ai_prep_tools",
  "/api/async-jobs/[id]/retry": "ai_prep_tools",
  "/api/ai/tool-settings": "ai_workbench",
  "/api/ai/tool-settings/test-connection": "ai_workbench",

  // 所有人和管理员
  "/api/notifications": "notifications",
  "/api/notifications/read": "notifications",
  "/api/feedback": "feedback",
  "/api/feedback/[id]": "admin_feedback",
  "/api/features": "admin_features",
  "/api/admin/features": "admin_features",
  "/api/admin/features/[key]": "admin_features",
  "/api/admin/features/[key]/grants": "admin_features",
  "/api/admin/features/[key]/grants/[userId]": "admin_features",
  "/api/admin/audit": "admin_audit",
  "/api/admin/usage": "admin_usage",
  "/api/admin/usage/[key]": "admin_usage",

  // 后台
  "/api/usage": "usage_records",
  "/api/usage/track": "usage_records",
  "/api/usage/failure": "usage_records",
  "/api/cron/release-submissions": "background_jobs",
  "/api/cron/sweep-stuck-ai-runs": "background_jobs",
  "/api/cron/sweep-stuck-jobs": "background_jobs",
  "/api/cron/weekly-insight": "weekly_insight",
  "/api/cron/feature-health": "background_jobs",
  "/api/cron/usage-report": "background_jobs",
  "/api/health/ready": "background_jobs",
  "/api/version": "background_jobs",
};

export function isFailureOwner(key: string): key is FailureOwner {
  return key in SYSTEM_FEATURES || !!getCatalogFeature(key);
}

export function ownerName(key: string): string {
  return getCatalogFeature(key)?.name ?? SYSTEM_FEATURES[key as SystemFeature] ?? SYSTEM_FEATURES.unknown;
}

export function ownerOfApi(route: string, role?: string | null): FailureOwner {
  const owner = API_OWNERS[route] ?? "unknown";
  if (typeof owner === "string") return owner;
  return role && role !== "student" ? owner.teacher : owner.student;
}

/**
 * 页面归哪个功能。先按「打开就算用了这个功能」的地址认；认不出再看功能所在的页面。
 * path 可以是真实地址，也可以是带 [id] 的路由；不知道角色时（服务器渲染出错）取第一个对得上的。
 */
export function ownerOfPage(path: string, role?: string | null): FailureOwner {
  const clean = path.split(/[?#]/)[0];
  if (clean === "/login") return "login";
  if (clean === "/register") return "register";
  // 测验和主观题共用一个地址，看地址分不出是哪种
  if (role !== "teacher" && role !== "admin" && matchRoute("/tasks/[id]", clean)) return "task_answer";
  const mine = FEATURE_CATALOG.filter((f) => !role || (f.roles as readonly string[]).includes(role));
  const hit =
    mine.find((f) => f.routes?.some((r) => r === clean || matchRoute(r, clean))) ??
    mine.find((f) => f.hostPages?.some((r) => r === clean || matchRoute(r, clean)));
  return (hit?.key as CatalogKey | undefined) ?? "unknown";
}
