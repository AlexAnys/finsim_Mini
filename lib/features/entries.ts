import { FEATURE_CATALOG, type CatalogKey, type EntryPlace } from "@/lib/features/catalog";

/**
 * 入口由功能目录生成（体检 F2）：侧边栏、顶栏 AI 按钮、老师/学生课程页标签都从 lib/features/catalog.ts 的 entries 排出来。
 * 加、改、下线一个入口只改目录；带试做开关的功能，开关对这个人没打开就不显示（FeatureGate）。
 */

export interface ResolvedEntry {
  key: CatalogKey;
  label: string;
  /** 侧边栏、顶栏：功能的第一个地址；课程标签：null */
  href: string | null;
  /** 课程标签的值；侧边栏、顶栏：null */
  tab: string | null;
  /** 试做开关；有的话开关没打开就不显示 */
  flag: string | null;
  alsoActiveFor: readonly string[];
  /** 功能自己没有地址（页面里的标签）：打开时要单独记一次使用 */
  inPage: boolean;
}

/** 某个位置、某个角色能看到的入口，按 order 排。没有角色时按学生算（和登录前的侧边栏一致）。 */
export function featureEntries(place: EntryPlace, role: string | null | undefined): ResolvedEntry[] {
  const who = role ?? "student";
  return FEATURE_CATALOG.flatMap((f) =>
    (f.entries ?? [])
      .filter((e) =>
        e.place === place &&
        f.roles.some((r) => r === who) &&
        (!e.roles || e.roles.some((r) => r === who))
      )
      .map((e) => ({
        order: e.order,
        entry: {
          key: f.key as CatalogKey,
          label: e.label,
          href: place === "sidebar" || place === "topbar" ? f.routes?.[0] ?? null : null,
          tab: e.tab ?? null,
          flag: f.flag ?? null,
          alsoActiveFor: e.alsoActiveFor ?? [],
          inPage: !f.routes?.length,
        },
      })),
  )
    .sort((a, b) => a.order - b.order)
    .map((x) => x.entry);
}

/** 开关没打开（或还没取到开关状态）时不显示带开关的入口，免得先闪出来再消失 */
export function isEntryVisible(entry: Pick<ResolvedEntry, "flag">, flagEnabled: boolean | null): boolean {
  return entry.flag === null || flagEnabled === true;
}
