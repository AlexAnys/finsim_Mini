/**
 * 「反馈」按钮和「点选元素」浮在弹窗上面。点它们不算点到弹窗外面：弹窗不关，填了一半的内容还在，
 * 反馈的截图里也才看得到当时的弹窗。所有弹窗都经 components/ui 的 Dialog、Sheet 走这里。
 */
export function isFeedbackInteraction(event: Event): boolean {
  if (document.querySelector("[data-feedback-picking]")) return true;
  return event.target instanceof Element && !!event.target.closest("[data-feedback-button]");
}

/** 套在弹窗的 onInteractOutside / onEscapeKeyDown 上 */
export function ignoreFeedback<E extends Event>(handler?: (event: E) => void) {
  return (event: E) => {
    if (isFeedbackInteraction(event)) event.preventDefault();
    else handler?.(event);
  };
}
