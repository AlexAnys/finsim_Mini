export interface DeidStudent { id: string; name: string }
export interface DeidSession {
  aliasOf(studentId: string): string;
  resolve(alias: string): string | null;
  sanitize(text: string, ownerId?: string): string;
  restore(text: string, allowedIds?: ReadonlySet<string>): string;
}

export const DEID_INSTRUCTION = "学生用代号表示，提到学生时原样写代号，不要猜测姓名，说明文字里不要写 SUB 或 EV 编号。";

function code(index: number, total: number) {
  return String(index + 1).padStart(Math.max(2, String(total).length), "0");
}

export function refCode(prefix: "SUB" | "EV", index: number, total: number): string {
  return prefix + code(index, total);
}

export function stripRefCodes(text: string): string {
  return text.replace(/(?<![a-z])(?:SUB|EV)\d+(?![a-z\d])/gi, "");
}

// AI 连着提到几个人时，后面几个常省掉「学生」：学生S01、S02。单写的 S 后面至少两位数字才算。
const STUDENT_ALIAS = /(?:学生\s?S|(?<![A-Za-z\d])S(?=\d\d))(\d+)/gi;

// 对照完整原文判断边界。只看截断后的 S1，无法知道它原本是不是 S12。
function aliasSafeEnd(text: string, end: number): number {
  if (end >= text.length) return text.length;
  for (const match of text.matchAll(STUDENT_ALIAS)) {
    if (match.index >= end) break;
    if (match.index + match[0].length > end) return match.index;
  }
  return end;
}

export function truncateDeidentified(text: string, limit: number): string {
  return text.slice(0, aliasSafeEnd(text, limit));
}

export function containsCompleteQuote(text: string, quote: string): boolean {
  if (!quote.trim()) return false;
  for (let start = text.indexOf(quote); start !== -1; start = text.indexOf(quote, start + 1)) {
    const end = start + quote.length;
    if (aliasSafeEnd(text, end) === end) return true;
  }
  return false;
}

function namePattern(name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return /^[a-z ]+$/i.test(name) ? "(?<![a-zA-Z])" + escaped + "(?![a-zA-Z])" : escaped;
}

/** 仅在单次聚合调用内使用。映射留在服务端，不能序列化进提示词或日志。 */
export function createDeidSession(students: Iterable<DeidStudent>): DeidSession {
  const names = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const { id, name: rawName } of students) {
    // 同一个 ID 在当前名册和旧缓存中可能有不同名字，统一编号，所有已知写法都要遮盖。
    const name = rawName.trim();
    if (!names.has(id)) names.set(id, name);
    if ([...name].length < 2) continue;
    const matches = byName.get(name) ?? [];
    if (!matches.includes(id)) matches.push(id);
    byName.set(name, matches);
  }

  const aliases = new Map<string, string>();
  const ids = new Map<string, string>();
  const width = code(0, names.size).length;
  for (const id of names.keys()) {
    const alias = "学生S" + code(aliases.size, names.size);
    aliases.set(id, alias);
    ids.set(alias, id);
  }

  // 评语或旧缓存里也可能嵌入提交、学生的 UUID。结构化的课程和课次 ID 不走这里。
  const uuid = /[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}/;
  const patterns = [...byName.keys()].sort((a, b) => b.length - a.length).map(namePattern);
  const matcher = new RegExp([uuid.source, ...patterns].join("|"), "g");
  function aliasOf(id: string): string {
    const alias = aliases.get(id);
    if (!alias) throw new Error("学生不在本次分析名册中");
    return alias;
  }
  function idOf(digits: string): string | null {
    // S013 可能是 S01 后面紧跟 3，不能猜成第 13 人。S002 的前两位 00 不是代号。
    if (digits.length > width && ids.has("学生S" + digits.slice(0, width))) return null;
    return ids.get("学生S" + code(Number(digits) - 1, names.size)) ?? null;
  }

  return {
    aliasOf,
    resolve: (alias) => idOf(/^(?:学生\s?)?S(\d+)$/i.exec(alias.trim())?.[1] ?? ""),
    sanitize(text, ownerId) {
      return text.replace(matcher, (match, offset) => {
        const matches = byName.get(match);
        if (!matches) return "（编号已隐藏）";
        const id = ownerId && matches.includes(ownerId) ? ownerId : matches.length === 1 ? matches[0] : null;
        if (!id) return "某学生";
        return aliasOf(id) + (/\d/.test(text[offset + match.length]) ? " " : "");
      });
    },
    restore(text, allowedIds) {
      return text.replace(STUDENT_ALIAS, (match, digits: string) => {
        const id = idOf(digits);
        if (id && allowedIds && !allowedIds.has(id)) return "某学生";
        return id ? names.get(id) ?? match : match;
      });
    },
  };
}
