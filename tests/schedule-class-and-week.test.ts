import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeUpcomingOccurrences } from "@/lib/services/weekly-insight.service";
import { deriveNextLesson, type NextLessonSlot } from "@/lib/utils/next-lesson";
import { firstWeekStart, getCurrentWeekNumber, getScheduleDatesForWeek, getWeekDates } from "@/lib/utils/schedule-dates";
import { buildMonthGrid, expandSlotsToDays } from "@/lib/utils/month-calendar";
import { filterThisWeekSlots } from "@/lib/utils/this-week-schedule";
import { courseClassLabel } from "@/lib/utils/teacher-courses-transforms";
import { buildKpiSummary, buildUpcomingSchedule } from "@/lib/utils/teacher-dashboard-transforms";

// 线上和 CI 的机器是 UTC，学生和老师的浏览器是北京时间；开学日存的 UTC 0 点在北京是 08:00，只有按北京时间跑才测得出周一早上那段。
process.env.TZ = "Asia/Shanghai";

// 2026-12-23 复查：新建的课只在 classes 里记班级，课表页直接读 course.class.name，整页崩掉；教学周每周一会少算一周。

describe("课程的班级名", () => {
  it("新建的课 class 是空的，从 classes 里读；旧课读 class；都没有是 null", () => {
    expect(courseClassLabel({ class: null, classes: [{ class: { name: "金融 2301" } }, { class: { name: "金融 2302" } }] })).toBe("金融 2301、金融 2302");
    expect(courseClassLabel({ class: { name: "旧班" }, classes: [] })).toBe("旧班");
    expect(courseClassLabel({ class: null, classes: [] })).toBeNull();
    expect(courseClassLabel(null)).toBeNull();
  });
  it("课表页、筛选框不再直接读 course.class.name", () => {
    for (const file of ["components/schedule/schedule-grid-tab.tsx", "components/analytics-v2/insights-filter-bar.tsx"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\.class\??\.name/);
    }
  });
});

it("首页的在教班级和学生数：刚建好、还没发任务的课也算", () => {
  const kpi = buildKpiSummary({
    courses: [{ id: "c", class: null, classes: [{ class: { id: "k", name: "金融 2301", _count: { students: 40 } } }] }] as never,
    taskInstances: [], periodSubmissions: [], statsPendingCount: 0,
  });
  expect(kpi).toMatchObject({ classCount: 1, studentCount: 40 });
});

describe("教学周", () => {
  const start = new Date("2026-09-07T00:00:00Z"); // 老师选 9 月 7 日（周一）时存的值
  it("周一一早就换到新的一周，周日还是这一周", () => {
    expect(getCurrentWeekNumber(start, new Date(2026, 8, 7, 0, 5))).toBe(1);
    expect(getCurrentWeekNumber(start, new Date(2026, 8, 13, 23, 50))).toBe(1);
    expect(getCurrentWeekNumber(start, new Date(2026, 8, 14, 0, 5))).toBe(2);
    expect(getCurrentWeekNumber(start, new Date(2026, 11, 28, 0, 0))).toBe(17);
    expect(getCurrentWeekNumber(start, new Date(2026, 8, 6, 12, 0))).toBe(0);
  });
  it("开学日不是周一：按那一周的周一算，课不会整体错位", () => {
    const wednesday = new Date("2026-09-09T00:00:00Z");
    expect(firstWeekStart(wednesday)).toEqual(new Date(2026, 8, 7));
    expect(getCurrentWeekNumber(wednesday, new Date(2026, 8, 14, 9, 0))).toBe(2);
    expect(getWeekDates(wednesday, 2).start).toEqual(new Date(2026, 8, 14));
  });
});

describe("开学日填周末、填周三", () => {
  const slot = (dayOfWeek: number, semesterStartDate: string, weekType = "all") => ({
    id: `${dayOfWeek}`, courseId: "c", dayOfWeek, slotIndex: 1, startWeek: 1, endWeek: 16, timeLabel: "08:30-10:05", classroom: null, weekType,
    course: { courseTitle: "公司金融", semesterStartDate },
  });
  const calendar = (slots: ReturnType<typeof slot>[], month0 = 8) => {
    const grid = buildMonthGrid(2026, month0, new Date(2026, month0, 1));
    expandSlotsToDays(slots, grid);
    return grid.filter((day) => day.slots.length > 0).map((day) => day.key);
  };
  it("周六开学：周末上课的班当天就是第 1 周，紧接着的周一也是第 1 周", () => {
    const saturday = "2026-09-05T00:00:00Z";
    const week = (day: number) => getCurrentWeekNumber(new Date(saturday), new Date(2026, 8, day, 7, 0));
    expect([4, 5, 7, 11, 12, 14].map(week)).toEqual([0, 1, 1, 1, 2, 2]);
    expect(calendar([slot(6, saturday, "odd")])).toEqual(["2026-09-05", "2026-09-19", "2026-10-03"]);
    expect(calendar([slot(1, saturday, "odd")])).toEqual(["2026-09-07", "2026-09-21", "2026-10-05"]);
    expect(getScheduleDatesForWeek(new Date(saturday), 6, 1, 2, "all")).toEqual([new Date(2026, 8, 5), new Date(2026, 8, 12)]);
    expect(getScheduleDatesForWeek(new Date(saturday), 1, 1, 2, "all")).toEqual([new Date(2026, 8, 7), new Date(2026, 8, 14)]);
  });
  it("周三开学：周一、周二还没有课，月历和本周课程都不显示", () => {
    const wednesday = "2026-09-09T00:00:00Z";
    expect(getCurrentWeekNumber(new Date(wednesday), new Date(2026, 8, 8, 9, 0))).toBe(0);
    expect(getCurrentWeekNumber(new Date(wednesday), new Date(2026, 8, 9, 9, 0))).toBe(1);
    expect(getScheduleDatesForWeek(new Date(wednesday), 1, 1, 2, "all")).toEqual([new Date(2026, 8, 14)]);
    expect(calendar([slot(1, wednesday), slot(3, wednesday)]).slice(0, 3)).toEqual(["2026-09-09", "2026-09-14", "2026-09-16"]);
    for (const today of [7, 9, 13]) { // 周一、周三、周日打开，看到的都是周三那节
      expect(filterThisWeekSlots([slot(1, wednesday), slot(3, wednesday)], new Date(2026, 8, today, 9, 0)).map((s) => s.id), `9 月 ${today} 日`).toEqual(["3"]);
    }
  });
});

describe("老师首页的近期课表", () => {
  const next = (weekType: string, now: Date, endWeek = 18) => buildUpcomingSchedule(
    [{ id: "s", dayOfWeek: 1, startWeek: 1, endWeek, weekType, timeLabel: "08:30-10:05", course: { id: "c", courseTitle: "公司金融", semesterStartDate: "2026-09-07T00:00:00.000Z" } }], 4, now,
  ).map((s) => s.date);
  it("单双周和课程卡片的「下次课」一致：下周一是第 17 周", () => {
    const wednesday = new Date(2026, 11, 23, 12, 0);
    expect(next("odd", wednesday)).toEqual(["2026-12-28"]);
    expect(next("even", wednesday)).toEqual(["2027-01-04"]);
  });
  it("开学第一天就显示当天的课；结课以后不再显示", () => {
    expect(next("all", new Date(2026, 8, 7, 7, 0))).toEqual(["2026-09-07"]);
    expect(next("all", new Date(2026, 11, 28, 7, 0), 16)).toEqual([]);
  });
});

describe("下次课", () => {
  const slot = (override: Partial<NextLessonSlot>): NextLessonSlot => ({
    id: "s", courseId: "c", dayOfWeek: 1, timeLabel: "08:30-10:05", startWeek: 1, endWeek: 18, weekType: "all",
    course: { id: "c", courseTitle: "公司金融", semesterStartDate: "2026-09-07T00:00:00Z" }, ...override,
  });
  const now = new Date(2026, 11, 23, 12, 0); // 第 16 周（双周）周三
  it("单双周按上课那天算：下周一是第 17 周，单周课上、双周课再等一周", () => {
    expect(deriveNextLesson("c", [slot({ weekType: "odd" })], now)?.date).toBe("下周一 08:30-10:05");
    expect(deriveNextLesson("c", [slot({ weekType: "even" })], now)?.date).toBe("1/4 周一 08:30-10:05");
  });
  it("结课的不再显示下次课", () => {
    expect(deriveNextLesson("c", [slot({ endWeek: 16 })], now)).toBeNull();
  });
});

describe("本周洞察里的近期课程", () => {
  const base = { slotIndex: 1, startWeek: 1, endWeek: 18, timeLabel: "08:30-10:05", classroom: null, weekType: "all",
    course: { id: "c", courseTitle: "公司金融", classId: null, semesterStartDate: new Date("2026-09-07T00:00:00Z"), class: null, classes: [{ class: { id: "k", name: "金融 2301" } }] } };
  const from = new Date("2026-12-20T19:30:00Z"); // 北京时间周一 12-21 03:30，定时生成的时刻
  const to = new Date(from.getTime() + 7 * 24 * 3600_000);
  const run = (dayOfWeek: number, weekType = "all") =>
    computeUpcomingOccurrences([{ ...base, id: "s", courseId: "c", dayOfWeek, weekType }], from, to).map((o) => `${o.date} ${o.weekday} ${o.className}`);
  it("周日的课也算进来，日期按北京时间", () => {
    expect(run(7)).toEqual(["2026-12-27 周日 金融 2301"]);
    expect(run(1)).toEqual(["2026-12-21 周一 金融 2301", "2026-12-28 周一 金融 2301"]);
  });
  it("这周不上的单双周课不算", () => {
    expect(run(3, "odd")).toEqual([]);
    expect(run(3, "even")).toEqual(["2026-12-23 周三 金融 2301"]);
  });
});
