import {
  getCurrentWeekNumber,
  isSlotActiveForWeek,
} from "@/lib/utils/schedule-dates";

export interface NextLessonSlot {
  id: string;
  courseId: string;
  course?: {
    id?: string;
    courseTitle?: string;
    semesterStartDate?: string | null;
  };
  dayOfWeek: number;
  timeLabel: string;
  classroom?: string | null;
  startWeek: number;
  endWeek: number;
  weekType?: "all" | "odd" | "even";
}

export interface NextLessonResult {
  title: string;
  date: string;
  classroom: string | null;
}

/** 往后最多找几周；再远就不算「下次课」了 */
const LOOK_AHEAD_WEEKS = 3;
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export function deriveNextLesson(
  courseId: string,
  slots: NextLessonSlot[],
  now: Date = new Date(),
): NextLessonResult | null {
  const courseSlots = slots.filter(
    (s) => (s.course?.id ?? s.courseId) === courseId,
  );
  if (courseSlots.length === 0) return null;

  const jsDay = now.getDay();
  const todayDayOfWeek = jsDay === 0 ? 7 : jsDay;
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  let best: { slot: NextLessonSlot; daysAhead: number; minutesFromNow: number } | null = null;

  for (const s of courseSlots) {
    const semesterStart = s.course?.semesterStartDate
      ? new Date(s.course.semesterStartDate)
      : null;
    const weekType = (s.weekType ?? "all") as "all" | "odd" | "even";
    const timeMatch = s.timeLabel?.match(/(\d{1,2}):(\d{2})/);
    const slotStartMin = timeMatch
      ? Number(timeMatch[1]) * 60 + Number(timeMatch[2])
      : 8 * 60;

    // 单双周和起止周要按「那天」是第几周算，不能按今天的周次：本周不上，下周可能就上
    const first = s.dayOfWeek - todayDayOfWeek;
    for (let daysAhead = first; daysAhead <= first + 7 * LOOK_AHEAD_WEEKS; daysAhead += 7) {
      if (daysAhead < 0 || (daysAhead === 0 && slotStartMin < currentMinutes)) continue;
      if (semesterStart) {
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead);
        if (!isSlotActiveForWeek(getCurrentWeekNumber(semesterStart, date), s.startWeek, s.endWeek, weekType)) continue;
      }
      const minutesFromNow = daysAhead * 24 * 60 + (slotStartMin - currentMinutes);
      if (!best || minutesFromNow < best.minutesFromNow) best = { slot: s, daysAhead, minutesFromNow };
      break;
    }
  }

  if (!best) return null;
  const { slot, daysAhead } = best;

  const weekday = WEEKDAY_LABELS[slot.dayOfWeek - 1]; // dayOfWeek 1..7 → index 0..6
  const weeksAhead = Math.floor((todayDayOfWeek - 1 + daysAhead) / 7);
  let dayLabel: string;
  if (daysAhead === 0) dayLabel = "今天";
  else if (daysAhead === 1) dayLabel = "明天";
  else if (weeksAhead === 0) dayLabel = weekday;
  else if (weeksAhead === 1) dayLabel = `下${weekday}`;
  else {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead);
    dayLabel = `${date.getMonth() + 1}/${date.getDate()} ${weekday}`;
  }

  return {
    title: slot.course?.courseTitle ?? "课程",
    date: `${dayLabel} ${slot.timeLabel}`,
    classroom: slot.classroom ?? null,
  };
}
