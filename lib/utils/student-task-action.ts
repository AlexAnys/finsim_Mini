// 学生任务行上的按钮去哪、写什么字。「我的任务」「仪表盘」「课程内容」三处共用，免得一处改了另一处没改。

export interface StudentTaskLink {
  id: string;
  taskType?: string | null;
  /** 任务本身的状态：published / closed … */
  instanceStatus?: string | null;
  /** 学生自己的状态：todo / overdue / submitted / grading / graded / failed */
  studentStatus: string;
  latestSubmissionId?: string | null;
  canSubmit?: boolean;
}

const HANDED_IN = new Set(["submitted", "grading", "graded", "failed"]);

/** 交过就算完成了这项任务：还在批改、等公布都算 */
export function isHandedIn(studentStatus: string | null | undefined): boolean {
  return HANDED_IN.has(studentStatus ?? "");
}

/** 课程进度：交过的任务数 / 看得到的任务数。「我的课程」和课程页用同一个算法 */
export function studentProgress(tasks: Array<{ studentStatus?: string | null }>) {
  const total = tasks.length;
  const done = tasks.filter((t) => isHandedIn(t.studentStatus)).length;
  return { total, done, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
}

export function answerHref(task: Pick<StudentTaskLink, "id" | "taskType">): string {
  return task.taskType === "simulation" ? `/sim/${task.id}` : `/tasks/${task.id}`;
}

/**
 * 再做一次的地址。带上「再做之前最近交的是哪一份」：作答页对得上才打开新的作答，
 * 所以交完以后刷新、或从课表和通知点进来，看到的都是「你已经交过」，不会又开一份空白卷。
 */
export function redoAnswerHref(task: Pick<StudentTaskLink, "id" | "taskType">, latestSubmissionId: string): string {
  return `${answerHref(task)}?redo=${latestSubmissionId}`;
}

/**
 * 学生打开作答页时，要不要先告诉他「你已经交过」。
 * 任务关闭以后一律先告诉：以前打开的是能写却交不上去的空白卷，限时测验还会接着倒数，
 * 把「剩 0 秒」记进草稿；老师重新开放后，再做一次一打开就自动交白卷。
 */
export function shouldShowHandedIn(
  instance: { status: string; handIns?: { latestSubmissionId: string | null } | null },
  redo: string | null,
): boolean {
  const latest = instance.handIns?.latestSubmissionId;
  if (!latest) return false;
  return instance.status === "closed" || (instance.status === "published" && latest !== redo);
}

export function studentTaskAction(task: StudentTaskLink): {
  href: string;
  label: string;
  /** 交过、还能再交时，重新作答的地址；要先确认，不能和「看结果」用同一个按钮 */
  redoHref: string | null;
} {
  const closed = task.instanceStatus === "closed";
  if (!isHandedIn(task.studentStatus)) {
    return { href: answerHref(task), label: closed ? "回看" : task.studentStatus === "overdue" ? "补交" : "开始", redoHref: null };
  }
  // 交过的一律去「我的成绩」看那一份。以前去的是作答页：打开的是空白新卷，
  // 限时测验一进去就开始倒数，到点自动交一份白卷，把原来的成绩盖掉
  return {
    href: task.latestSubmissionId ? `/grades?focus=${task.latestSubmissionId}` : "/grades",
    label: task.studentStatus !== "graded" ? "查看" : closed ? "查看结果" : "结果",
    redoHref: !closed && task.canSubmit && task.latestSubmissionId ? redoAnswerHref(task, task.latestSubmissionId) : null,
  };
}
