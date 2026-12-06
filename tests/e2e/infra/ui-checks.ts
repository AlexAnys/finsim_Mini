import type { Page } from "@playwright/test";

/**
 * Things a user notices that "the page opens" does not catch (audit F5, 2026-12):
 * - a button that does nothing when clicked (no click handler anywhere near it);
 * - placeholder copy such as 「即将上线」 shipped to users;
 * - on a phone: the page is wider than the screen, or a control is covered by another element.
 * Each finding is a short Chinese sentence; callers compare them with the known-issue list.
 */
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
export const PLACEHOLDER_TEXT = /即将上线|后续版本|敬请期待|功能开发中|coming soon|lorem ipsum/i;

export async function inspectPage(page: Page, { phone }: { phone: boolean }): Promise<string[]> {
  return page.evaluate(({ phone, placeholder }) => {
    const found: string[] = [];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const s = getComputedStyle(el);
      return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
    };
    const name = (el: Element) =>
      (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title") || el.tagName.toLowerCase())
        .trim().replace(/\s+/g, " ").replace(/\d+/g, "N").slice(0, 24);
    // React keeps each element's props on the DOM node, in production builds too.
    const props = (el: Element) => {
      const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
      return key ? (el as unknown as Record<string, Record<string, unknown>>)[key] : null;
    };
    const ACTIONS = ["onClick", "onPointerDown", "onPointerUp", "onMouseDown", "onMouseUp", "onKeyDown", "onTouchStart", "onSelect"];
    for (const el of document.querySelectorAll("button, [role=button]")) {
      if (!visible(el) || (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      let live = !!el.closest("a[href], label, summary") || ((el as HTMLButtonElement).type === "submit" && !!(el as HTMLButtonElement).form);
      for (let node: Element | null = el, depth = 0; node && node !== document.body && depth < 4 && !live; node = node.parentElement, depth++) {
        const p = props(node);
        live = !!p && ACTIONS.some((a) => typeof p[a] === "function");
      }
      if (!live) found.push(`按钮点了没反应「${name(el)}」`);
    }
    const text = document.body.innerText;
    for (const line of text.split("\n")) if (new RegExp(placeholder, "i").test(line)) found.push(`占位文字「${line.trim().slice(0, 30)}」`);
    if (phone) {
      const width = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > width + 2) found.push("手机上页面比屏幕宽，可以左右拖动");
      for (const el of document.querySelectorAll("button, a[href], input, textarea, select, [role=button], [role=tab]")) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > width) continue;
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (top && !el.contains(top) && !top.contains(el)) found.push(`手机上「${name(el)}」被「${name(top)}」挡住`);
      }
    }
    return [...new Set(found)];
  }, { phone, placeholder: PLACEHOLDER_TEXT.source });
}
