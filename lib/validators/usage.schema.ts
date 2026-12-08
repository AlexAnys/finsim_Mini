import { z } from "zod";

/** 功能使用汇总的统计天数：默认 14 天（两周一次的功能评审），最多 180 天 */
export const usageDaysSchema = z.coerce.number().int().min(1).max(180).default(14);
