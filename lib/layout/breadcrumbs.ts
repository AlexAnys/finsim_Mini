import type { UserRole } from "@/lib/types";

export interface Crumb {
  label: string;
  isLast: boolean;
}

const LABELS: Record<string, string> = {
  dashboard: "仪表盘",
  courses: "我的课程",
  grades: "我的成绩",
  schedule: "课表",
  "study-buddy": "学习伙伴",
  tasks: "任务中心",
  groups: "班级管理",
  analytics: "数据洞察",
  "analytics-v2": "数据洞察",
  instances: "已发布的任务",
  announcements: "公告管理",
  "ai-assistant": "AI 备课工具",
  "ai-settings": "AI 设置",
  "ai-workbench": "AI 用量与设置",
  "ai-usage": "AI 用量",
  audit: "审计中心",
  feedback: "反馈收件箱",
  features: "试做功能",
  usage: "功能使用",
  drafts: "草稿",
  settings: "账户设置",
  new: "新建",
  insights: "洞察分析",
};

function roleRoot(role: UserRole | undefined): string {
  switch (role) {
    case "teacher":
      return "教师";
    case "admin":
      return "管理员";
    case "student":
    default:
      return "学生";
  }
}

// 老师端同一段路径叫法不同（学生的「我的课程」在老师这里是「课程管理」）
const TEACHER_LABELS: Record<string, string> = {
  courses: "课程管理",
  tasks: "任务",
  schedule: "课表管理",
};

function labelFor(segment: string, teacherSide: boolean): string {
  return (teacherSide ? TEACHER_LABELS[segment] : undefined) ?? LABELS[segment] ?? segment;
}

function isOpaqueId(segment: string): boolean {
  return /^[0-9a-f-]{8,}$/i.test(segment);
}

export function deriveCrumbs(
  pathname: string,
  role: UserRole | undefined,
): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  const root: Crumb = { label: roleRoot(role), isLast: false };

  let pageSegments = segments;
  const teacherSide = segments[0] === "teacher" || segments[0] === "admin";
  if (teacherSide) {
    pageSegments = segments.slice(1);
  }

  const crumbs: Crumb[] = [root];
  for (const seg of pageSegments) {
    if (isOpaqueId(seg)) continue;
    crumbs.push({ label: labelFor(seg, teacherSide), isLast: false });
  }
  if (crumbs.length > 0) {
    crumbs[crumbs.length - 1].isLast = true;
  }
  return crumbs;
}
