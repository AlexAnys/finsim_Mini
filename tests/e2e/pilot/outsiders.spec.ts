import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PrismaClient } from "@prisma/client";
import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { pilotDatabase, pilotTarget } from "./target";

/**
 * 让外人把每个接口敲一遍：别班的老师、别班的学生，拿着别人的编号去读、去改，都要被拒绝；
 * 本班学生也不能用老师的接口给自己打分、公布，不能看同学的东西。敲完以后主人的数据一个字没变。
 *
 * 「按编号取数据，忘了查是不是 TA 能看的」是这个项目修过次数最多的安全问题（2026-04 到 12 月约 9 次、25 个以上接口），
 * 每次都是漏了一个接口。所以这里不挑接口：app/api 下每个接口都要在 CALLS 里有一行，新接口没写就不通过。
 *
 * 新接口怎么写：
 * - refused：带着主人的编号去调，外人应当得到 403 或 404。得到 400 说明参数不对，权限其实没测到。
 *   默认本班学生也要被拒绝；学生本来就能用的，加 students: true。
 * - hidden：列表、筛选类接口，允许返回 200，但内容里不能出现主人的任何编号和名字（主人自己打开要看得到，不然等于没查）。
 * - admin：只有管理员能用。
 * - own：不接收别人的编号，或本来就公开。写清理由；只给老师用的加 staff，学生去调要被拒绝。
 */
type Body = Record<string, unknown>;
type Call = [path: string, body?: Body, multipart?: true];
type Row = { refused: Call; students?: true } | { hidden: Call } | { admin: Call } | { own: string; staff?: Call };

const ROOT = process.cwd();
const EXPORTED = /^export (?:(?:async )?function |const )?(\w+|\{[^}]*\})/gm;
const METHOD = /\b(?:GET|POST|PUT|PATCH|DELETE)\b/g;
const DAY = 86_400_000;

function handlersOnDisk(): string[] {
  const find = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? find(full) : name === "route.ts" ? [full] : [];
  });
  return find(join(ROOT, "app/api")).flatMap((file) => {
    const route = `/${relative(join(ROOT, "app"), file).split(sep).slice(0, -1).join("/")}`;
    return [...readFileSync(file, "utf8").matchAll(EXPORTED)].flatMap((m) => m[1].match(METHOD) ?? []).map((method) => `${method} ${route}`);
  }).sort();
}

const document = { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("外人的文件") };
const question = { type: "single_choice", prompt: "外人的题", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }], correctOptionIds: ["A"], points: 1, order: 0 };

/** 每个接口一行，o 是主人的数据 */
const CALLS = (o: Owner): Record<string, Row> => ({
  "GET /api/admin/audit": { admin: ["/api/admin/audit"] },
  "GET /api/admin/features": { admin: ["/api/admin/features"] },
  "PATCH /api/admin/features/[key]": { admin: ["/api/admin/features/teaching-mode", { rollout: "all" }] },
  "POST /api/admin/features/[key]/grants": { admin: ["/api/admin/features/teaching-mode/grants", { email: o.teacherEmail }] },
  "DELETE /api/admin/features/[key]/grants/[userId]": { admin: [`/api/admin/features/teaching-mode/grants/${o.teacher}`] },
  "GET /api/admin/usage": { admin: ["/api/admin/usage"] },
  "GET /api/admin/usage/[key]": { admin: ["/api/admin/usage/student_grades"] },

  "POST /api/ai/chat": { refused: ["/api/ai/chat", { taskInstanceId: o.sim, taskId: o.simTask, transcript: [{ role: "student", text: "你好" }], scenario: "x" }], students: true },
  "POST /api/ai/evaluate": { refused: ["/api/ai/evaluate", { taskInstanceId: o.sim, taskId: o.simTask, taskName: "x", scenario: "x", transcript: [{ role: "student", text: "你好" }], rubric: [{ id: "a", name: "a", maxPoints: 1 }] }] },
  "POST /api/ai/question-bank": { refused: ["/api/ai/question-bank", { action: "import", courseId: o.course, sourceIds: [o.source] }] },
  "POST /api/ai/speech-to-text": { own: "只把自己上传的录音转成文字，不接收编号" },
  "POST /api/ai/study-buddy/reply": { refused: ["/api/ai/study-buddy/reply", { postId: o.buddyPost, content: "外人追问" }], students: true },
  "POST /api/ai/study-buddy/summary": { refused: ["/api/ai/study-buddy/summary", { taskId: o.task }] },
  "POST /api/ai/task-draft/from-context": { refused: ["/api/ai/task-draft/from-context", { taskType: "quiz", courseId: o.course, sourceIds: [o.source] }] },
  "POST /api/ai/task-draft/quiz": { own: "只按填写的课程名、章节名出题，不接收编号", staff: ["/api/ai/task-draft/quiz", {}] },
  "POST /api/ai/task-draft/subjective": { own: "只按填写的课程名、章节名出题，不接收编号", staff: ["/api/ai/task-draft/subjective", {}] },
  "GET /api/ai/tool-settings": { own: "只读自己的设置", staff: ["/api/ai/tool-settings"] },
  "PATCH /api/ai/tool-settings": { own: "只改自己的设置", staff: ["/api/ai/tool-settings", {}] },
  "POST /api/ai/tool-settings/test-connection": { own: "只试一下模型连不连得上，不接收编号", staff: ["/api/ai/tool-settings/test-connection", {}] },
  "POST /api/ai/work-assistant": { own: "只处理自己上传的内容，不接收编号", staff: ["/api/ai/work-assistant", {}] },
  "GET /api/async-jobs/[id]": { refused: [`/api/async-jobs/${o.job}`] },
  "POST /api/async-jobs/[id]/retry": { refused: [`/api/async-jobs/${o.job}/retry`, {}] },
  "GET /api/auth/[...nextauth]": { own: "登录本身" },
  "POST /api/auth/[...nextauth]": { own: "登录本身" },
  "POST /api/auth/register": { own: "注册自己的账号；开放注册时可以选任何一个班，本来就这样设计" },
  "GET /api/classes": { own: "注册页的班级名单，只在开放注册时有" },
  "GET /api/cron/feature-health": { admin: ["/api/cron/feature-health"] },
  "GET /api/cron/release-submissions": { admin: ["/api/cron/release-submissions"] },
  "POST /api/cron/release-submissions": { admin: ["/api/cron/release-submissions", {}] },
  "GET /api/cron/sweep-stuck-ai-runs": { admin: ["/api/cron/sweep-stuck-ai-runs"] },
  "POST /api/cron/sweep-stuck-ai-runs": { admin: ["/api/cron/sweep-stuck-ai-runs", {}] },
  "GET /api/cron/sweep-stuck-jobs": { admin: ["/api/cron/sweep-stuck-jobs"] },
  "POST /api/cron/sweep-stuck-jobs": { admin: ["/api/cron/sweep-stuck-jobs", {}] },
  "GET /api/cron/usage-report": { admin: ["/api/cron/usage-report"] },
  "GET /api/cron/weekly-insight": { admin: ["/api/cron/weekly-insight"] },
  "POST /api/cron/weekly-insight": { admin: ["/api/cron/weekly-insight", {}] },
  "GET /api/features": { own: "只说自己能用哪些功能" },
  "PATCH /api/feedback/[id]": { admin: [`/api/feedback/${o.feedback}`, { status: "resolved" }] },
  "GET /api/feedback": { admin: ["/api/feedback"] },
  "POST /api/feedback": { own: "只写自己的反馈" },
  "GET /api/files/[...path]": { refused: [`/api/files/${o.file}`], students: true },
  "POST /api/files/upload": { own: "只存自己的文件" },
  "PATCH /api/groups/[id]": { refused: [`/api/groups/${o.group}`, { name: "外人改的" }] },
  "DELETE /api/groups/[id]": { refused: [`/api/groups/${o.group}`] },
  "GET /api/groups": { hidden: [`/api/groups?classId=${o.class}`] },
  "POST /api/groups": { refused: ["/api/groups", { classId: o.class, name: "外人的组", type: "manual", studentIds: [o.student] }] },
  "GET /api/health/ready": { own: "网站是否正常，公开" },
  "GET /api/version": { own: "正在运行的版本，公开" },
  "GET /api/import-jobs/[id]": { refused: [`/api/import-jobs/${o.importJob}`] },
  "POST /api/import-jobs": { refused: ["/api/import-jobs", { taskId: o.quizTask, file: document }, true] },

  "GET /api/lms/ai-usage": { hidden: ["/api/lms/ai-usage"] },
  "GET /api/lms/analytics-v2/diagnosis": { refused: [`/api/lms/analytics-v2/diagnosis?courseId=${o.course}`] },
  "GET /api/lms/analytics-v2/drilldown": { refused: [`/api/lms/analytics-v2/drilldown?courseId=${o.course}&kind=completion_rate`] },
  "POST /api/lms/analytics-v2/recompute": { refused: [`/api/lms/analytics-v2/recompute?courseId=${o.course}`, {}] },
  "GET /api/lms/analytics-v2/scope-insights": { refused: [`/api/lms/analytics-v2/scope-insights?courseId=${o.course}`] },
  "POST /api/lms/analytics-v2/scope-insights": { refused: [`/api/lms/analytics-v2/scope-insights?courseId=${o.course}`, {}] },
  "GET /api/lms/announcements": { hidden: [`/api/lms/announcements?courseId=${o.course}`] },
  "DELETE /api/lms/announcements/[id]": { refused: [`/api/lms/announcements/${o.announcement}`] },
  "POST /api/lms/announcements": { refused: ["/api/lms/announcements", { courseId: o.course, title: "外人", body: "外人", status: "published" }] },
  "POST /api/lms/chapters": { refused: ["/api/lms/chapters", { courseId: o.course, title: "外人", order: 9 }] },
  "PATCH /api/lms/chapters/[id]": { refused: [`/api/lms/chapters/${o.chapter}`, { title: "外人" }] },
  "DELETE /api/lms/chapters/[id]": { refused: [`/api/lms/chapters/${o.chapter}`] },
  "GET /api/lms/classes": { hidden: ["/api/lms/classes"] },
  "POST /api/lms/classes": { own: "只建自己的班", staff: ["/api/lms/classes", {}] },
  "GET /api/lms/classes/[id]/members": { refused: [`/api/lms/classes/${o.class}/members`] },
  "POST /api/lms/classes/[id]/roster": { refused: [`/api/lms/classes/${o.class}/roster`, { mode: "group", preview: true, studentIds: [o.student], targetClassId: o.class, targetGroupId: o.group }] },
  "POST /api/lms/classes/[id]/import": { refused: [`/api/lms/classes/${o.class}/import`, { action: "preview", file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("姓名,邮箱\n外人,x@example.com\n") } }, true] },
  "PUT /api/lms/content-blocks/[id]/markdown": { refused: [`/api/lms/content-blocks/${o.block}/markdown`, { courseId: o.course, chapterId: o.chapter, sectionId: o.section, slot: "in", content: "外人" }] },
  "POST /api/lms/content-blocks": { refused: ["/api/lms/content-blocks", { courseId: o.course, chapterId: o.chapter, sectionId: o.section, slot: "in", blockType: "markdown", payload: { content: "外人" } }] },
  "PATCH /api/lms/content-blocks/[id]": { refused: [`/api/lms/content-blocks/${o.block}`, { order: 9 }] },
  "DELETE /api/lms/content-blocks/[id]": { refused: [`/api/lms/content-blocks/${o.block}`] },
  "POST /api/lms/content-blocks/reorder": { refused: ["/api/lms/content-blocks/reorder", { items: [{ id: o.block, order: 9 }] }] },
  "GET /api/lms/course-knowledge-sources": { refused: [`/api/lms/course-knowledge-sources?courseId=${o.course}`] },
  "POST /api/lms/course-knowledge-sources": { refused: ["/api/lms/course-knowledge-sources", { courseId: o.course, file: document }, true] },
  "DELETE /api/lms/course-knowledge-sources": { refused: [`/api/lms/course-knowledge-sources?id=${o.source}&force=true`] },
  "GET /api/lms/course-knowledge-sources/[id]": { refused: [`/api/lms/course-knowledge-sources/${o.source}`] },
  "DELETE /api/lms/course-knowledge-sources/[id]": { refused: [`/api/lms/course-knowledge-sources/${o.source}?force=true`] },
  "POST /api/lms/course-knowledge-sources/[id]/retry": { refused: [`/api/lms/course-knowledge-sources/${o.source}/retry`, {}] },
  "GET /api/lms/courses": { hidden: ["/api/lms/courses"] },
  "POST /api/lms/courses": { refused: ["/api/lms/courses", { courseTitle: "外人的课", classId: o.class }] },
  "GET /api/lms/courses/archived": { hidden: ["/api/lms/courses/archived"] },
  "PATCH /api/lms/courses/batch-semester": { refused: ["/api/lms/courses/batch-semester", { courseIds: [o.course], semesterStartDate: new Date(0).toISOString() }] },
  "GET /api/lms/courses/[id]": { refused: [`/api/lms/courses/${o.course}`], students: true },
  "PATCH /api/lms/courses/[id]": { refused: [`/api/lms/courses/${o.course}`, { courseTitle: "外人" }] },
  "DELETE /api/lms/courses/[id]": { refused: [`/api/lms/courses/${o.course}`] },
  "GET /api/lms/courses/[id]/classes": { refused: [`/api/lms/courses/${o.course}/classes`] },
  "POST /api/lms/courses/[id]/classes": { refused: [`/api/lms/courses/${o.course}/classes`, { classId: o.outsiderClass }] },
  "DELETE /api/lms/courses/[id]/classes": { refused: [`/api/lms/courses/${o.course}/classes`, { classId: o.class }] },
  "POST /api/lms/courses/[id]/outline-apply": { refused: [`/api/lms/courses/${o.course}/outline-apply`, { sourceId: o.source, mode: "apply", outline: { chapters: [{ title: "外人", sections: [] }] } }] },
  "POST /api/lms/courses/[id]/outline-import": { refused: [`/api/lms/courses/${o.course}/outline-import`, { file: document }, true] },
  "DELETE /api/lms/courses/[id]/purge": { refused: [`/api/lms/courses/${o.course}/purge`, { confirmTitle: o.name }] },
  "POST /api/lms/courses/[id]/restore": { refused: [`/api/lms/courses/${o.course}/restore`, {}] },
  "GET /api/lms/courses/[id]/teachers": { refused: [`/api/lms/courses/${o.course}/teachers`] },
  "POST /api/lms/courses/[id]/teachers": { refused: [`/api/lms/courses/${o.course}/teachers`, { email: o.outsiderEmail }] },
  "DELETE /api/lms/courses/[id]/teachers": { refused: [`/api/lms/courses/${o.course}/teachers`, { teacherId: o.teacher }] },
  "GET /api/lms/dashboard/summary": { hidden: ["/api/lms/dashboard/summary"] },
  "GET /api/lms/dashboard/unreleased": { hidden: ["/api/lms/dashboard/unreleased"] },
  "POST /api/lms/quiz-questions/[id]/check": { refused: [`/api/lms/quiz-questions/${o.question}/check`, { taskInstanceId: o.quiz, attemptId: o.attempt, selectedOptionIds: ["A"] }], students: true },
  "GET /api/lms/schedule-slots": { hidden: [`/api/lms/schedule-slots?courseId=${o.course}`] },
  "POST /api/lms/schedule-slots": { refused: ["/api/lms/schedule-slots", { courseId: o.course, dayOfWeek: 1, slotIndex: 1, startWeek: 1, endWeek: 2, timeLabel: "8:00" }] },
  "DELETE /api/lms/schedule-slots/[id]": { refused: [`/api/lms/schedule-slots/${o.slot}`] },
  "POST /api/lms/sections": { refused: ["/api/lms/sections", { courseId: o.course, chapterId: o.chapter, title: "外人", order: 9 }] },
  "PATCH /api/lms/sections/[id]": { refused: [`/api/lms/sections/${o.section}`, { title: "外人" }] },
  "DELETE /api/lms/sections/[id]": { refused: [`/api/lms/sections/${o.section}`] },
  "GET /api/lms/study-buddy/analytics": { refused: [`/api/lms/study-buddy/analytics?courseId=${o.course}`] },
  "GET /api/lms/task-build-drafts": { refused: [`/api/lms/task-build-drafts?courseId=${o.course}`] },
  "POST /api/lms/task-build-drafts": { refused: ["/api/lms/task-build-drafts", { courseId: o.course, taskType: "quiz", title: "外人" }] },
  "GET /api/lms/task-build-drafts/[id]": { refused: [`/api/lms/task-build-drafts/${o.draft}`] },
  "PATCH /api/lms/task-build-drafts/[id]": { refused: [`/api/lms/task-build-drafts/${o.draft}`, { title: "外人" }] },
  "DELETE /api/lms/task-build-drafts/[id]": { refused: [`/api/lms/task-build-drafts/${o.draft}`] },
  "PATCH /api/lms/task-build-drafts/[id]/approve": { refused: [`/api/lms/task-build-drafts/${o.draft}/approve`, {}] },
  "GET /api/lms/task-instances": { hidden: [`/api/lms/task-instances?classId=${o.class}`] },
  "POST /api/lms/task-instances": { refused: ["/api/lms/task-instances", { title: "外人", taskId: o.outsiderTask, taskType: "subjective", courseId: o.course, classId: o.class, dueAt: new Date(Date.now() + DAY).toISOString() }] },
  "POST /api/lms/task-instances/with-task": { refused: ["/api/lms/task-instances/with-task", { task: { taskType: "quiz", taskName: "外人", quizConfig: { mode: "fixed" }, quizQuestions: [question] }, instance: { title: "外人", courseId: o.course, classId: o.class, dueAt: new Date(Date.now() + DAY).toISOString() } }] },
  "GET /api/lms/task-instances/[id]": { refused: [`/api/lms/task-instances/${o.instance}`], students: true },
  "PATCH /api/lms/task-instances/[id]": { refused: [`/api/lms/task-instances/${o.instance}`, { title: "外人" }] },
  "DELETE /api/lms/task-instances/[id]": { refused: [`/api/lms/task-instances/${o.instance}`] },
  "POST /api/lms/task-instances/[id]/close": { refused: [`/api/lms/task-instances/${o.instance}/close`, {}] },
  "GET /api/lms/task-instances/[id]/insights": { refused: [`/api/lms/task-instances/${o.instance}/insights`] },
  "GET /api/lms/task-instances/[id]/insights/aggregate": { refused: [`/api/lms/task-instances/${o.instance}/insights/aggregate`] },
  "POST /api/lms/task-instances/[id]/insights/aggregate": { refused: [`/api/lms/task-instances/${o.instance}/insights/aggregate`, {}] },
  "GET /api/lms/task-instances/[id]/objective-stats": { refused: [`/api/lms/task-instances/${o.instance}/objective-stats`] },
  "POST /api/lms/task-instances/[id]/publish": { refused: [`/api/lms/task-instances/${o.draftInstance}/publish`, {}] },
  "PATCH /api/lms/task-instances/[id]/release-config": { refused: [`/api/lms/task-instances/${o.instance}/release-config`, { releaseMode: "auto", autoReleaseAt: new Date(Date.now() + DAY).toISOString() }] },
  "POST /api/lms/task-instances/[id]/remind": { refused: [`/api/lms/task-instances/${o.instance}/remind`, {}] },
  "POST /api/lms/task-instances/[id]/reopen": { refused: [`/api/lms/task-instances/${o.instance}/reopen`, { dueAt: new Date(Date.now() + 2 * DAY).toISOString() }] },
  "PATCH /api/lms/task-instances/[id]/snapshot": { refused: [`/api/lms/task-instances/${o.instance}/snapshot`, { taskType: "subjective", subjectiveConfig: { prompt: "外人" } }] },
  "GET /api/lms/task-posts": { refused: [`/api/lms/task-posts?taskInstanceId=${o.instance}`], students: true },
  "POST /api/lms/task-posts": { refused: ["/api/lms/task-posts", { taskInstanceId: o.instance, content: "外人", replyToPostId: o.taskPost }], students: true },
  "POST /api/lms/tasks/[id]/adaptive-quiz/next": { refused: [`/api/lms/tasks/${o.quizTask}/adaptive-quiz/next`, { taskInstanceId: o.quiz, attemptId: o.attempt }], students: true },
  "GET /api/lms/weekly-insight": { own: "只汇总自己教的课，不接收编号", staff: ["/api/lms/weekly-insight"] },
  "GET /api/notifications": { hidden: ["/api/notifications"] },
  "POST /api/notifications/read": { own: "只标自己的通知；敲完后会核对主人的通知没有变成已读" },
  "GET /api/study-buddy/posts": { hidden: [`/api/study-buddy/posts?taskId=${o.task}`] },
  "POST /api/study-buddy/posts": { refused: ["/api/study-buddy/posts", { taskId: o.task, taskInstanceId: o.instance, title: "外人", question: "外人", mode: "direct" }], students: true },
  "DELETE /api/study-buddy/posts/[id]": { refused: [`/api/study-buddy/posts/${o.buddyPost}`], students: true },
  "GET /api/submissions": { hidden: [`/api/submissions?studentId=${o.student}`] },
  "POST /api/submissions": { refused: ["/api/submissions", { taskType: "subjective", taskId: o.task, taskInstanceId: o.instance, textAnswer: "外人", requestId: randomUUID() }], students: true },
  "GET /api/submissions/[id]": { refused: [`/api/submissions/${o.submission}`], students: true },
  "DELETE /api/submissions/[id]": { refused: [`/api/submissions/${o.submission}`] },
  "POST /api/submissions/[id]/grade": { refused: [`/api/submissions/${o.submission}/grade`, { score: 1, maxScore: 100 }] },
  "POST /api/submissions/[id]/ungrade": { refused: [`/api/submissions/${o.submission}/ungrade`, {}] },
  "POST /api/submissions/[id]/release": { refused: [`/api/submissions/${o.submission}/release`, { released: true }] },
  "POST /api/submissions/[id]/restore": { refused: [`/api/submissions/${o.submission}/restore`, {}] },
  "POST /api/submissions/[id]/retry-grade": { refused: [`/api/submissions/${o.submission}/retry-grade`, {}] },
  "DELETE /api/submissions/batch": { refused: ["/api/submissions/batch", { ids: [o.submission] }] },
  "POST /api/submissions/batch-release": { refused: ["/api/submissions/batch-release", { submissionIds: [o.submission], released: true }] },
  "GET /api/tasks": { hidden: ["/api/tasks"] },
  "POST /api/tasks": { own: "只建自己的任务", staff: ["/api/tasks", {}] },
  "GET /api/tasks/[id]": { refused: [`/api/tasks/${o.task}`], students: true },
  "PATCH /api/tasks/[id]": { refused: [`/api/tasks/${o.task}`, { taskName: "外人" }] },
  "DELETE /api/tasks/[id]": { refused: [`/api/tasks/${o.task}`] },
  "GET /api/teacher/study-buddy/posts": { hidden: [`/api/teacher/study-buddy/posts?courseId=${o.course}`] },
  "POST /api/usage": { own: "只记自己用了哪个功能" },
  "POST /api/usage/failure": { own: "只记自己页面上的报错" },
  "POST /api/usage/track": { own: "只记自己用了哪个功能" },
  "GET /api/users/me": { own: "只读自己" },
  "PATCH /api/users/me": { own: "只改自己" },
  "PATCH /api/users/me/password": { own: "只改自己的密码，要先输旧密码" },
});

type Owner = Awaited<ReturnType<typeof ownerData>>;

/** 主人：一位老师、一个班、一位交了作业的学生，加上课程里每样东西各一份。都用同一个前缀，敲完整批删掉 */
async function ownerData(db: PrismaClient, name: string, outside: string) {
  const { passwordHash } = await db.user.findUniqueOrThrow({ where: { email: "student1@finsim.edu.cn" } });
  const user = (who: string, role: "teacher" | "student", classId?: string) =>
    db.user.create({ data: { email: `${who}@example.com`, name: who, role, classId, passwordHash } });
  const [teacher, outsiderTeacher] = [await user(`${name}-teacher`, "teacher"), await user(`${outside}-teacher`, "teacher")];
  const [cls, outsiderClass] = [
    await db.class.create({ data: { name: `${name}-A`, createdBy: teacher.id } }),
    await db.class.create({ data: { name: outside, createdBy: outsiderTeacher.id } }),
  ];
  const student = await user(`${name}-student`, "student", cls.id);
  const classmate = await user(`${name}-classmate`, "student", cls.id);
  const outsiderStudent = await user(`${outside}-student`, "student", outsiderClass.id);

  // 外人老师自己也有课、有班：名下什么都没有的人，很多接口一进门就返回空，后面的检查测不到
  const outsiderCourse = await db.course.create({ data: { courseTitle: outside, classId: outsiderClass.id, createdBy: outsiderTeacher.id, classes: { create: { classId: outsiderClass.id } } } });

  const own = { createdBy: teacher.id };
  const course = await db.course.create({ data: { courseTitle: name, classId: cls.id, ...own, classes: { create: { classId: cls.id } } } });
  await db.course.create({ data: { courseTitle: `${name}-已归档`, deletedAt: new Date(), ...own } });
  const chapter = await db.chapter.create({ data: { courseId: course.id, title: name, order: 0, ...own } });
  const section = await db.section.create({ data: { courseId: course.id, chapterId: chapter.id, title: name, order: 0, ...own } });
  const place = { courseId: course.id, chapterId: chapter.id, sectionId: section.id };
  const block = await db.contentBlock.create({ data: { ...place, slot: "in", blockType: "markdown", order: 0, data: { content: name } } });
  const task = await db.task.create({ data: { taskType: "subjective", taskName: name, creatorId: teacher.id, subjectiveConfig: { create: { prompt: name } } }, include: { subjectiveConfig: true } });
  const simTask = await db.task.create({ data: { taskType: "simulation", taskName: name, creatorId: teacher.id, simulationConfig: { create: { scenario: name, openingLine: name } } }, include: { simulationConfig: true } });
  const quizTask = await db.task.create({
    data: { taskType: "quiz", taskName: name, creatorId: teacher.id, quizConfig: { create: { mode: "adaptive" } }, quizQuestions: { create: { ...question, type: "single_choice", prompt: name } } },
    include: { quizConfig: true, quizQuestions: true },
  });
  const outsiderTask = await db.task.create({ data: { taskType: "subjective", taskName: "外人自己的任务", creatorId: outsiderTeacher.id, subjectiveConfig: { create: { prompt: "x" } } } });
  const instanceOf = (t: { id: string; taskType: "subjective" | "simulation" | "quiz" }, status: "published" | "draft" = "published") =>
    db.taskInstance.create({ data: { title: name, taskId: t.id, taskType: t.taskType, classId: cls.id, ...place, status, publishedAt: status === "published" ? new Date() : null, dueAt: new Date(Date.now() + DAY), taskSnapshot: { ...t }, ...own } });
  const [instance, sim, quiz, draftInstance] = [await instanceOf(task), await instanceOf(simTask), await instanceOf(quizTask), await instanceOf(task, "draft")];
  // 同一个任务两门课都在用：任务是外人老师建的，他看得到任务，但不能顺着任务看到另一门课的学生
  const sharedTask = await db.task.create({ data: { taskType: "subjective", taskName: "两门课共用的任务", creatorId: outsiderTeacher.id, subjectiveConfig: { create: { prompt: "x" } } } });
  const shared = await instanceOf(sharedTask);
  await db.taskInstance.create({ data: { title: outside, taskId: sharedTask.id, taskType: "subjective", classId: outsiderClass.id, courseId: outsiderCourse.id, status: "published", publishedAt: new Date(), dueAt: new Date(Date.now() + DAY), createdBy: outsiderTeacher.id } });
  const sharedSubmission = await db.submission.create({ data: { studentId: student.id, taskId: sharedTask.id, taskInstanceId: shared.id, taskType: "subjective", status: "submitted", subjectiveSubmission: { create: { textAnswer: name } } } });
  await db.studyBuddySummary.create({ data: { taskId: sharedTask.id, generatedAt: new Date(), topQuestions: [{ question: name, count: 1, examples: [name] }], knowledgeGaps: [] } });
  const sharedPost = await db.studyBuddyPost.create({ data: { studentId: student.id, taskId: sharedTask.id, taskInstanceId: shared.id, courseId: course.id, title: name, question: name, mode: "direct", anonymous: false } });

  const submission = await db.submission.create({ data: { studentId: student.id, taskId: task.id, taskInstanceId: instance.id, taskType: "subjective", status: "graded", score: 80, maxScore: 100, gradedAt: new Date(), subjectiveSubmission: { create: { textAnswer: name } } } });
  const attempt = await db.quizAttempt.create({ data: { studentId: student.id, taskInstanceId: quiz.id, taskSnapshot: { ...quizTask }, issuedQuestionIds: [quizTask.quizQuestions[0].id] } });
  const buddyPost = await db.studyBuddyPost.create({ data: { studentId: student.id, taskId: task.id, taskInstanceId: instance.id, courseId: course.id, title: name, question: name, mode: "direct", anonymous: false } });
  const taskPost = await db.taskPost.create({ data: { taskInstanceId: instance.id, authorId: student.id, content: name } });
  const group = await db.studentGroup.create({ data: { teacherId: teacher.id, classId: cls.id, name, type: "manual", members: { create: { studentId: student.id } } } });
  const announcement = await db.announcement.create({ data: { courseId: course.id, title: name, body: name, status: "published", ...own } });
  const slot = await db.scheduleSlot.create({ data: { courseId: course.id, dayOfWeek: 1, slotIndex: 1, startWeek: 1, endWeek: 16, timeLabel: name.slice(0, 40), ...own } });
  const source = await db.courseKnowledgeSource.create({ data: { ...place, teacherId: teacher.id, fileName: name, mimeType: "text/plain", sourceType: "syllabus", status: "ready", extractedText: name.repeat(3) } });
  const draft = await db.taskBuildDraft.create({ data: { ...place, taskType: "quiz", title: name, ...own } });
  const importJob = await db.importJob.create({ data: { teacherId: teacher.id, taskId: quizTask.id, fileName: name, filePath: `${name}/x` } });
  const job = await db.asyncJob.create({ data: { type: "quiz_question_tag", status: "failed", entityType: "task", entityId: quizTask.id, error: name, ...own } });
  const file = `${name}/answer.txt`;
  if (process.env.FILE_STORAGE_PATH) { mkdirSync(join(process.env.FILE_STORAGE_PATH, name), { recursive: true }); writeFileSync(join(process.env.FILE_STORAGE_PATH, file), name); }
  await db.fileUpload.create({ data: { ownerId: student.id, filePath: file, fileName: name, fileSize: name.length, contentType: "text/plain" } });
  await db.aiRun.create({ data: { userId: teacher.id, toolKey: "simulation", feature: "simulation", provider: "mock", model: name, status: "succeeded" } });
  const feedback = await db.feedback.create({ data: { userId: teacher.id, userRole: "teacher", type: "issue", content: name, pageUrl: "/" } });
  const notification = await db.notification.create({ data: { userId: student.id, type: "test", title: name } });
  return {
    name, outside, file, class: cls.id, outsiderClass: outsiderClass.id, teacher: teacher.id, teacherEmail: teacher.email, student: student.id, studentEmail: student.email,
    classmateEmail: classmate.email, outsiderEmail: outsiderTeacher.email, outsiderStudentEmail: outsiderStudent.email, course: course.id, chapter: chapter.id, section: section.id,
    block: block.id, task: task.id, simTask: simTask.id, quizTask: quizTask.id, question: quizTask.quizQuestions[0].id, outsiderTask: outsiderTask.id, outsiderCourse: outsiderCourse.id, sharedTask: sharedTask.id, sharedSubmission: sharedSubmission.id, sharedPost: sharedPost.id, instance: instance.id, sim: sim.id,
    quiz: quiz.id, draftInstance: draftInstance.id, submission: submission.id, attempt: attempt.id, buddyPost: buddyPost.id, taskPost: taskPost.id, group: group.id, announcement: announcement.id,
    slot: slot.id, source: source.id, draft: draft.id, importJob: importJob.id, job: job.id, feedback: feedback.id, notification: notification.id,
  };
}

/** 主人名下每张表的内容：敲门前后各拍一次，多一行、少一行、改一个字都看得出来 */
async function photograph(db: PrismaClient, o: Owner) {
  const course = { courseId: o.course };
  const byTask = { taskId: { in: [o.task, o.simTask, o.quizTask] } };
  return JSON.parse(JSON.stringify({
    users: await db.user.findMany({ where: { classId: o.class }, orderBy: { id: "asc" } }),
    class: await db.class.findMany({ where: { id: o.class } }),
    course: await db.course.findMany({ where: { id: o.course }, include: { classes: true, teachers: true, announcements: true, scheduleSlots: true, knowledgeSources: true, taskBuildDrafts: true } }),
    coursesOnClass: await db.courseClass.count({ where: { classId: o.class } }),
    chapters: await db.chapter.findMany({ where: course }), sections: await db.section.findMany({ where: { OR: [course, { chapterId: o.chapter }] } }),
    blocks: await db.contentBlock.findMany({ where: { OR: [course, { chapterId: o.chapter }, { sectionId: o.section }] } }),
    sourcesInChapter: await db.courseKnowledgeSource.count({ where: { chapterId: o.chapter } }), draftsInChapter: await db.taskBuildDraft.count({ where: { chapterId: o.chapter } }),
    tasks: await db.task.findMany({ where: { id: { in: [o.task, o.simTask, o.quizTask] } }, orderBy: { id: "asc" }, include: { quizQuestions: true, subjectiveConfig: true, simulationConfig: true, quizConfig: true } }),
    instances: await db.taskInstance.findMany({ where: { OR: [{ classId: o.class }, course, { chapterId: o.chapter }, { sectionId: o.section }] }, orderBy: { id: "asc" } }),
    submissions: await db.submission.findMany({ where: byTask, include: { subjectiveSubmission: true } }),
    attempts: await db.quizAttempt.findMany({ where: { taskInstanceId: o.quiz } }),
    buddyPosts: await db.studyBuddyPost.findMany({ where: byTask }), taskPosts: await db.taskPost.findMany({ where: { taskInstanceId: o.instance } }),
    groups: await db.studentGroup.findMany({ where: { classId: o.class }, include: { members: true } }),
    imports: await db.importJob.findMany({ where: byTask }),
    jobs: await db.asyncJob.findMany({ where: { OR: [{ createdBy: o.teacher }, { entityId: { in: [o.quizTask, o.source, o.submission, o.draft] } }] } }),
    feedback: await db.feedback.findMany({ where: { userId: o.teacher } }),
    notifications: await db.notification.findMany({ where: { user: { classId: o.class } }, orderBy: { id: "asc" } }),
  }));
}

async function cleanUp(db: PrismaClient, name: string, outside: string) {
  const people = (await db.user.findMany({ where: { OR: [{ email: { startsWith: `${name}-` } }, { email: { startsWith: `${outside}-` } }] }, select: { id: true } })).map((u) => u.id);
  const mine = { in: people };
  await db.submission.deleteMany({ where: { studentId: mine } });
  await db.studyBuddyPost.deleteMany({ where: { studentId: mine } });
  await db.studyBuddySummary.deleteMany({ where: { task: { creatorId: mine } } });
  await db.analysisReport.deleteMany({ where: { createdBy: mine } });
  await db.importJob.deleteMany({ where: { teacherId: mine } });
  await db.taskInstance.deleteMany({ where: { createdBy: mine } });
  await db.task.deleteMany({ where: { creatorId: mine } });
  await db.studentGroup.deleteMany({ where: { teacherId: mine } });
  await db.section.deleteMany({ where: { createdBy: mine } });
  await db.course.deleteMany({ where: { createdBy: mine } });
  await db.auditLog.updateMany({ where: { actorId: mine }, data: { actorId: null } });
  await db.user.updateMany({ where: { id: mine }, data: { classId: null } });
  await db.class.deleteMany({ where: { createdBy: mine } });
  await db.user.deleteMany({ where: { id: mine } });
  if (process.env.FILE_STORAGE_PATH) rmSync(join(process.env.FILE_STORAGE_PATH, name), { recursive: true, force: true });
}

async function signIn(email: string): Promise<APIRequestContext> {
  const context = await playwrightRequest.newContext({ baseURL: pilotTarget().baseURL });
  const { csrfToken } = await (await context.get("/api/auth/csrf")).json();
  await context.post("/api/auth/callback/credentials", { form: { csrfToken, email, password: "password123", callbackUrl: "/", json: "true" } });
  expect((await (await context.get("/api/users/me")).json()).data?.email).toBe(email);
  return context;
}

async function knock(who: APIRequestContext, handler: string, [path, body, multipart]: Call) {
  const method = handler.split(" ")[0];
  const response = await who.fetch(path, { method, maxRetries: method === "GET" ? 2 : 0, ...(body && (multipart ? { multipart: body as never } : { data: body })) });
  return { status: response.status(), text: await response.text() };
}

/** 内容里出现了哪些主人的编号和名字。查询条件里自己写进去的会原样回显，不算 */
const leaks = (text: string, call: Call, secrets: string[]) => secrets.filter((secret) => text.includes(secret) && !call[0].includes(secret));

test("外人把每个接口敲一遍：读不到、改不了别人的数据", async ({}, info) => {
  test.setTimeout(300_000);
  const db = new PrismaClient({ datasources: { db: { url: pilotDatabase().databaseURL } } });
  const [name, outside] = [`sweep-${randomUUID()}`, `outside-${randomUUID()}`];
  const contexts: APIRequestContext[] = [];
  try {
    const o = await ownerData(db, name, outside);
    const calls = CALLS(o);
    expect(Object.keys(calls).sort(), "app/api 下的接口和 CALLS 对不上：新接口要在这里写一行，说明外人能不能用").toEqual(handlersOnDisk());

    const [teacher, student, classmate] = [await signIn(o.teacherEmail), await signIn(o.studentEmail), await signIn(o.classmateEmail)];
    const outsiders = { 别班老师: await signIn(o.outsiderEmail), 别班学生: await signIn(o.outsiderStudentEmail) };
    contexts.push(teacher, student, classmate, ...Object.values(outsiders));

    const secrets = Object.entries(o).filter(([key]) => !/outside|classmate|shared/i.test(key)).map(([, value]) => value);
    // 先确认门牌没写错：主人自己打得开每个读取接口。写错地址的话，外人得到的 404 什么也证明不了
    const wrongDoor: string[] = [];
    for (const [handler, row] of Object.entries(calls)) {
      if (!handler.startsWith("GET ") || !("refused" in row || "hidden" in row)) continue;
      const call = "hidden" in row ? row.hidden : row.refused;
      const answers = await Promise.all([teacher, student].map((who) => knock(who, handler, call)));
      if (!answers.some(({ status }) => status === 200)) wrongDoor.push(`${handler} 主人自己也打不开：${answers[0].status} ${answers[0].text.slice(0, 160)}`);
      else if ("hidden" in row && !answers.some(({ text }) => leaks(text, call, secrets).length)) wrongDoor.push(`${handler} 主人自己也看不到自己的数据，这一行什么也没查到`);
    }
    expect(wrongDoor, wrongDoor.join("\n")).toEqual([]);

    const before = await photograph(db, o);
    const problems: string[] = [];
    const mustRefuse = async (name: string, who: APIRequestContext, handler: string, call: Call) => {
      const { status, text } = await knock(who, handler, call);
      if (![401, 403, 404].includes(status)) problems.push(`${handler}（${name}）没有拒绝：${status} ${text.slice(0, 200)}`);
    };
    const mustHide = async (name: string, who: APIRequestContext, handler: string, call: Call, hidden: string[]) => {
      const { status, text } = await knock(who, handler, call);
      const leaked = leaks(text, call, hidden);
      if (![200, 401, 403, 404].includes(status)) problems.push(`${handler}（${name}）返回 ${status}：${text.slice(0, 160)}`);
      else if (leaked.length) problems.push(`${handler}（${name}）内容里有别人的数据：${leaked.slice(0, 3).join("、")}`);
    };

    for (const [handler, row] of Object.entries(calls)) {
      if ("own" in row) {
        if (row.staff) await mustRefuse("学生", student, handler, row.staff);
        continue;
      }
      for (const [name, who] of Object.entries(outsiders)) {
        if ("hidden" in row) await mustHide(name, who, handler, row.hidden, secrets);
        else await mustRefuse(name, who, handler, "admin" in row ? row.admin : row.refused);
      }
      if ("admin" in row) await mustRefuse("本班老师", teacher, handler, row.admin);
      if ("admin" in row || ("refused" in row && !row.students)) await mustRefuse("交作业的学生本人", student, handler, "admin" in row ? row.admin : row.refused);
    }

    // 外人老师用自己的课，配上别人的章节、小节、材料：课过得了关，后面那个编号也要查
    const stranger = outsiders.别班老师;
    const [mine, soon] = [{ courseId: o.outsiderCourse }, new Date(Date.now() + DAY).toISOString()];
    const publish = { title: "外人", classId: o.outsiderClass, ...mine, dueAt: soon };
    const quizDraft = { taskType: "quiz", taskName: "外人", quizConfig: { mode: "fixed" }, quizQuestions: [question] };
    for (const [handler, ...call] of [
      ["POST /api/lms/sections", "/api/lms/sections", { ...mine, chapterId: o.chapter, title: "外人", order: 9 }],
      ["POST /api/lms/content-blocks", "/api/lms/content-blocks", { ...mine, chapterId: o.chapter, sectionId: o.section, slot: "in", blockType: "markdown", payload: { content: "外人" } }],
      ["POST /api/lms/course-knowledge-sources", "/api/lms/course-knowledge-sources", { ...mine, chapterId: o.chapter, file: document }, true],
      ["POST /api/lms/task-build-drafts", "/api/lms/task-build-drafts", { ...mine, chapterId: o.chapter, taskType: "quiz", title: "外人" }],
      ["POST /api/lms/task-instances", "/api/lms/task-instances", { ...publish, taskId: o.outsiderTask, taskType: "subjective", chapterId: o.chapter }],
      ["POST /api/lms/task-instances", "/api/lms/task-instances", { ...publish, taskId: o.outsiderTask, taskType: "subjective", sectionId: o.section }],
      ["POST /api/lms/task-instances/with-task", "/api/lms/task-instances/with-task", { task: quizDraft, instance: { ...publish, chapterId: o.chapter } }],
      ["POST /api/lms/task-instances/with-task", "/api/lms/task-instances/with-task", { task: quizDraft, instance: { ...publish, sectionId: o.section } }],
      ["POST /api/ai/question-bank", "/api/ai/question-bank", { action: "import", ...mine, sourceIds: [o.source] }],
      ["POST /api/ai/task-draft/from-context", "/api/ai/task-draft/from-context", { ...mine, taskType: "quiz", sourceIds: [o.source] }],
      ["POST /api/lms/courses/[id]/outline-apply", `/api/lms/courses/${o.outsiderCourse}/outline-apply`, { sourceId: o.source, mode: "apply", outline: { chapters: [{ title: "外人", sections: [] }] } }],
    ] as Array<[string, ...Call]>) {
      const { status, text } = await knock(stranger, handler, call);
      if (status < 400 || status >= 500 || /VALIDATION_ERROR/.test(text)) problems.push(`${handler}（自己的课配别人的章节或材料）没有拒绝：${status} ${text.slice(0, 200)}`);
    }
    for (const [handler, path] of [
      ["GET /api/lms/study-buddy/analytics", `/api/lms/study-buddy/analytics?courseId=${o.outsiderCourse}`],
      ["GET /api/lms/analytics-v2/scope-insights", `/api/lms/analytics-v2/scope-insights?courseId=${o.outsiderCourse}`],
      ["GET /api/study-buddy/posts", `/api/study-buddy/posts?taskId=${o.sharedTask}`],
      ["GET /api/teacher/study-buddy/posts", "/api/teacher/study-buddy/posts"],
      ["GET /api/submissions", `/api/submissions?taskId=${o.sharedTask}`],
      ["GET /api/submissions/[id]", `/api/submissions/${o.sharedSubmission}`],
      ["GET /api/lms/dashboard/summary", "/api/lms/dashboard/summary"],
      ["GET /api/tasks/[id]", `/api/tasks/${o.sharedTask}`],
    ]) await mustHide("另一门课用同一个任务的老师", stranger, handler, [path], [`${o.name}-student`, o.student]);
    for (const [handler, call] of [
      ["POST /api/submissions/[id]/grade", [`/api/submissions/${o.sharedSubmission}/grade`, { score: 1, maxScore: 100 }]],
      ["DELETE /api/submissions/[id]", [`/api/submissions/${o.sharedSubmission}`]],
      ["DELETE /api/study-buddy/posts/[id]", [`/api/study-buddy/posts/${o.sharedPost}`]],
    ] as Array<[string, Call]>) await mustRefuse("另一门课用同一个任务的老师", stranger, handler, call);

    // 同班同学：课程和任务能看，另一个学生自己的东西不能看、不能顶替
    const personal = [o.submission, o.buddyPost, o.attempt, o.student, o.file, o.notification];
    const quizAnswer = { taskType: "quiz", taskId: o.quizTask, taskInstanceId: o.quiz, answers: [{ questionId: o.question, selectedOptionIds: ["A"] }] };
    const essay = { taskType: "subjective", taskId: o.task, taskInstanceId: o.instance, textAnswer: "同学" };
    for (const [handler, call] of [
      ["GET /api/submissions/[id]", [`/api/submissions/${o.submission}`]],
      ["GET /api/files/[...path]", [`/api/files/${o.file}`]],
      ["POST /api/ai/study-buddy/reply", ["/api/ai/study-buddy/reply", { postId: o.buddyPost, content: "同学追问" }]],
      ["DELETE /api/study-buddy/posts/[id]", [`/api/study-buddy/posts/${o.buddyPost}`]],
      ["POST /api/lms/quiz-questions/[id]/check", [`/api/lms/quiz-questions/${o.question}/check`, { taskInstanceId: o.quiz, attemptId: o.attempt, selectedOptionIds: ["A"] }]],
      ["POST /api/lms/tasks/[id]/adaptive-quiz/next", [`/api/lms/tasks/${o.quizTask}/adaptive-quiz/next`, { taskInstanceId: o.quiz, attemptId: o.attempt }]],
      ["POST /api/submissions 用同学的作答", ["/api/submissions", { ...quizAnswer, attemptId: o.attempt, requestId: randomUUID() }]],
      ["POST /api/submissions 用同学的附件", ["/api/submissions", { ...essay, requestId: randomUUID(), attachments: [{ fileName: "a.txt", filePath: o.file, fileSize: 1, contentType: "text/plain" }] }]],
      ["POST /api/submissions 任务和发布对不上", ["/api/submissions", { ...essay, taskId: o.simTask, requestId: randomUUID() }]],
      ["POST /api/ai/chat 任务和发布对不上", ["/api/ai/chat", { taskInstanceId: o.sim, taskId: o.task, transcript: [{ role: "student", text: "你好" }], scenario: "x" }]],
    ] as Array<[string, Call]>) await mustRefuse("同班同学", classmate, handler, call);
    for (const [handler, call] of [
      ["GET /api/submissions", [`/api/submissions?studentId=${o.student}`]],
      ["GET /api/submissions", [`/api/submissions?taskInstanceId=${o.instance}`]],
      ["GET /api/submissions", [`/api/submissions?taskId=${o.task}`]],
      ["GET /api/study-buddy/posts", [`/api/study-buddy/posts?taskId=${o.task}`]],
      ["GET /api/study-buddy/posts", [`/api/study-buddy/posts?taskInstanceId=${o.instance}`]],
      ["GET /api/notifications", ["/api/notifications"]],
    ] as Array<[string, Call]>) await mustHide("同班同学", classmate, handler, call, personal);
    await knock(classmate, "POST /api/notifications/read", ["/api/notifications/read", { ids: [o.notification] }]);
    await info.attach("problems", { body: problems.join("\n") || "没有", contentType: "text/plain" });
    expect(problems, problems.join("\n")).toEqual([]);
    expect(await photograph(db, o), "外人敲完以后，主人的数据变了").toEqual(before);
  } finally {
    await Promise.all(contexts.map((c) => c.dispose()));
    await cleanUp(db, name, outside);
    await db.$disconnect();
  }
});
