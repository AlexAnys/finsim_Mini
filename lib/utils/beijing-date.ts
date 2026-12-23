/** 把一个时刻挪成北京时间的钟面：之后用 getUTCDay()、getUTCHours() 这类读，服务器在哪个时区都一样 */
export const beijingClock = (date: Date) => new Date(date.getTime() + 8 * 60 * 60 * 1000);

/** 这个时刻在北京是哪一天，如 2026-09-01 */
export const beijingDate = (date: Date) => beijingClock(date).toISOString().slice(0, 10);
