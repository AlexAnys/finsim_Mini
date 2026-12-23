/**
 * 第 1 教学周从哪天算起（本地日期 0 点）。
 * 开学日存的是 UTC 0 点，在北京是当天 08:00：直接拿毫秒数除以 7 天，每周一 08:00 前都会少算一周，所以按日期数。
 * 周一到周五开学，从那一周的周一算，整个课表才不会错位；
 * 周六、周日开学，就从那天算：周末上课的班当天就是第 1 周，紧接着的周一也还是第 1 周。
 */
export function firstWeekStart(semesterStart: Date): Date {
  const day = (semesterStart.getDay() + 6) % 7; // 周一 0 … 周日 6
  return new Date(semesterStart.getFullYear(), semesterStart.getMonth(), semesterStart.getDate() - (day >= 5 ? 0 : day));
}

/** 开学日当天 0 点（本地日期）。第 1 周里开学日之前的几天还没有课 */
function semesterFirstDay(semesterStart: Date): Date {
  return new Date(semesterStart.getFullYear(), semesterStart.getMonth(), semesterStart.getDate());
}

/**
 * 某一天是第几教学周（不传就是今天）。还没开学返回 0。
 */
export function getCurrentWeekNumber(semesterStart: Date, now: Date = new Date()): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (today < semesterFirstDay(semesterStart)) return 0;
  const days = Math.round((today.getTime() - firstWeekStart(semesterStart).getTime()) / (24 * 60 * 60 * 1000));
  return Math.floor(days / 7) + 1;
}

/**
 * Get the first and last dates of a specific teaching week.
 */
export function getWeekDates(semesterStart: Date, weekNumber: number): { start: Date; end: Date } {
  const start = firstWeekStart(semesterStart);
  start.setDate(start.getDate() + (weekNumber - 1) * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

/**
 * Check if a schedule slot should be active for a given week number.
 */
export function isSlotActiveForWeek(
  weekNumber: number,
  startWeek: number,
  endWeek: number,
  weekType: "all" | "odd" | "even"
): boolean {
  if (weekNumber < startWeek || weekNumber > endWeek) return false;
  if (weekType === "odd") return weekNumber % 2 === 1;
  if (weekType === "even") return weekNumber % 2 === 0;
  return true;
}

/**
 * Get actual dates for a schedule slot across the semester.
 */
export function getScheduleDatesForWeek(
  semesterStart: Date,
  dayOfWeek: number,
  startWeek: number,
  endWeek: number,
  weekType: "all" | "odd" | "even"
): Date[] {
  const dates: Date[] = [];
  for (let week = startWeek; week <= endWeek; week++) {
    if (!isSlotActiveForWeek(week, startWeek, endWeek, weekType)) continue;
    const date = getWeekDates(semesterStart, week).start;
    date.setDate(date.getDate() + ((dayOfWeek - date.getDay() + 7) % 7));
    if (date >= semesterFirstDay(semesterStart)) dates.push(date);
  }
  return dates;
}
