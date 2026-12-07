/**
 * Problems the 2026-12 audit found that are on the fix list but not fixed yet (ids match the audit report).
 * The checks assert each is still there, so a fix must also delete its line; anything not listed fails.
 */
const TOPBAR = "1-1 顶栏「通知」铃铛没接功能（第 3 批，做成站内通知）";

// "<role> <computer|phone> <page shape or *> <finding from ui-checks.ts>"
export const KNOWN_UI_FINDINGS: Record<string, string> = {
  "student computer * 按钮点了没反应「通知」": TOPBAR,
  "teacher computer * 按钮点了没反应「通知」": TOPBAR,
  "admin computer * 按钮点了没反应「通知」": TOPBAR,
};

// "<audit id> <what is compared>" → why it is still wrong; metric-reconciliation.spec.ts asserts it still differs.
export const KNOWN_WRONG_NUMBERS: Record<string, string> = {};
