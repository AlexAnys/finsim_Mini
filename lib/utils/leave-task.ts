/**
 * 作答页的「返回任务」：退回进任务之前的页面。直接打开、没有上一页的，学生去任务中心，老师预览去这个班的班级页，不会点了没反应。
 */
export function leaveTask(router: { replace: (href: string) => void }, taskInstanceId: string, isPreview?: boolean) {
  const fallback = isPreview ? `/teacher/instances/${taskInstanceId}` : "/tasks";
  // 浏览器支持 Navigation API 时，它只列出本站连续的历史：不够退就直接去 fallback，不会退到别的网站或空白页
  const nav = (window as unknown as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  if (nav?.currentEntry && nav.currentEntry.index >= 0) {
    if (nav.currentEntry.index > 0) window.history.back();
    else router.replace(fallback);
    return;
  }
  const before = window.location.href;
  let moved = false;
  const onPop = () => {
    moved = true;
  };
  window.addEventListener("popstate", onPop, { once: true });
  window.history.back();
  window.setTimeout(() => {
    window.removeEventListener("popstate", onPop);
    if (!moved && window.location.href === before) router.replace(fallback);
  }, 500);
}
