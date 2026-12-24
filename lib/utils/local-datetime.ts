/**
 * 把 ISO datetime / null 转成 <input type="datetime-local"> 接受的 yyyy-MM-ddTHH:mm 字符串
 * （本地时区 — 与教师"我看到的截止时间"一致）
 */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
