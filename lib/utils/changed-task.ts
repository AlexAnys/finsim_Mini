import { toast } from "sonner";

// 学生正做着，老师改了任务：交卷会被拒（TASK_VERSION_CHANGED）。三种作答页都在原地换成新的一版，
// 不重新打开页面，写过的都不动。自适应测验一直用自己那一份题，不会被这样拒。

interface ShownTask {
  id: string;
  status: string;
  contentVersion?: number;
  handIns?: unknown;
}

/** 作答页交卷被拒时，把服务器的回应交给它：是老师改过任务、页面也换成了新的，回 true；其余回 false，照常报错 */
export type SwitchToChangedTask = (refusal: { error?: { code?: string } } | null) => Promise<boolean>;

export function changedTaskSwitcher<T extends ShownTask>(shown: T, show: (next: T) => void): SwitchToChangedTask {
  return async (refusal) => {
    if (refusal?.error?.code !== "TASK_VERSION_CHANGED") return false;
    const body = await fetch(`/api/lms/task-instances/${shown.id}`, { cache: "no-store" }).then((res) => res.json()).catch(() => null);
    const next = body?.success ? (body.data as T) : null;
    // 读不到、刚被关闭，或版本其实没变：不换，学生写着的页面留在原处
    if (!next || next.status !== "published" || next.contentVersion === shown.contentVersion) return false;
    // 「你已经交过」只在打开页面时判断；另一个页面刚交过，也不把这一页写着的换掉
    show({ ...next, handIns: shown.handIns });
    return true;
  };
}

export function tellTaskChanged() {
  toast.info("老师刚改了这份任务，你写的都还在，看一眼再交", { duration: 10_000 });
}
