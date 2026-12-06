/**
 * Problems the 2026-12 audit found that are on the fix list but not fixed yet (ids match the audit report).
 * The checks assert each is still there, so a fix must also delete its line; anything not listed fails.
 */
const TOPBAR = "1-1 顶栏「通知」「AI 助手」没接功能（第 3 批，随 D2）";
const FEEDBACK_BUTTON = "2-4 右下角「反馈」按钮在手机上挡住按钮（第 2 批）";

// "<role> <computer|phone> <page shape or *> <finding from ui-checks.ts>"
export const KNOWN_UI_FINDINGS: Record<string, string> = {
  "student computer * 按钮点了没反应「通知」": TOPBAR,
  "student computer * 按钮点了没反应「AI 助手」": TOPBAR,
  "teacher computer * 按钮点了没反应「通知」": TOPBAR,
  "teacher computer * 按钮点了没反应「AI 助手」": TOPBAR,
  "admin computer * 按钮点了没反应「通知」": TOPBAR,
  "admin computer * 按钮点了没反应「AI 助手」": TOPBAR,
  "student computer /courses/:id 按钮点了没反应「继续上次」": "1-4 学生课程页「继续上次」没接功能（第 2 批）",
  "student phone /courses/:id 按钮点了没反应「继续上次」": "1-4 学生课程页「继续上次」没接功能（第 2 批）",
  "student phone /courses/:id 手机上页面比屏幕宽，可以左右拖动": "2 学生课程页手机超宽（第 2 批）",
  "student phone /tasks 手机上页面比屏幕宽，可以左右拖动": "2-6 学生「我的任务」手机超宽（第 2 批）",
  "student phone /study-buddy 手机上页面比屏幕宽，可以左右拖动": "2-7 学生「学习伙伴」手机超宽（第 2 批）",
  "student phone /settings 手机上「显示当前密码」被「反馈」挡住": FEEDBACK_BUTTON,
  "teacher phone /teacher/groups 手机上「批量导入学生」被「反馈」挡住": FEEDBACK_BUTTON,
  "teacher phone /teacher/tasks/:id 手机上页面比屏幕宽，可以左右拖动": "2-6 老师任务详情手机超宽（第 2 批）",
};

// "<audit id> <what is compared>" → why it is still wrong; metric-reconciliation.spec.ts asserts it still differs.
export const KNOWN_WRONG_NUMBERS: Record<string, string> = {};
