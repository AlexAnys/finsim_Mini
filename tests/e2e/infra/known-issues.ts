/**
 * Problems the 2026-12 audit found that are on the fix list but not fixed yet (ids match the audit report).
 * The checks assert each is still there, so a fix must also delete its line; anything not listed fails.
 */
// "<role> <computer|phone> <page shape or *> <finding from ui-checks.ts>"
export const KNOWN_UI_FINDINGS: Record<string, string> = {};

// "<audit id> <what is compared>" → why it is still wrong; metric-reconciliation.spec.ts asserts it still differs.
export const KNOWN_WRONG_NUMBERS: Record<string, string> = {};
