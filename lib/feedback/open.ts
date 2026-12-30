/**
 * On phones the floating 「反馈」 button would cover page controls (audit 2-4), so it is not shown there;
 * the mobile top bar and the simulation's bars (bottom on phones, top on computers) open the same dialog through this event.
 */
export const OPEN_FEEDBACK_EVENT = "finsim:open-feedback";

export function openFeedback() {
  window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));
}
