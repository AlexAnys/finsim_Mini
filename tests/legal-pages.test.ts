import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/components/auth/login-form";
import RegisterPage from "@/app/(auth)/register/page";
import PrivacyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import { PUBLIC_PAGES } from "@/lib/features/catalog";
import { policyFacts } from "@/lib/legal/policy-facts";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ status: "unauthenticated" }) }));

describe("登录前阅读隐私政策和使用条款", () => {
  it.each([LoginForm, RegisterPage])("两个入口都能在独立页面打开，并隔离来源窗口", (Form) => {
    const html = renderToStaticMarkup(createElement(Form));
    for (const href of ["/privacy", "/terms"]) {
      const link = html.match(/<a [^>]+>/g)?.find((tag) => tag.includes(`href="${href}"`));
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
      expect(PUBLIC_PAGES).toContain(href);
    }
  });

  it("静态正文包含实际的数据范围、去标识限制、确认项和返回登录入口", () => {
    const privacy = renderToStaticMarkup(createElement(PrivacyPage));
    const terms = renderToStaticMarkup(createElement(TermsPage));
    for (const html of [privacy, terms]) {
      expect(html).toContain('href="/login"');
      expect(html).toContain("返回登录");
    }
    for (const [label, value] of Object.entries(policyFacts)) {
      expect(privacy).toContain(label);
      expect(privacy).toContain(value);
    }
    for (const word of ["截图", "浏览器", "近期报错", "去标识化", "单字名", "补充要求", "AI 服务商", "证件号", "手机号", "银行卡号"]) {
      expect(privacy).toContain(word);
    }
    expect(terms).toContain("AI 初评仅供参考");
    expect(terms).toContain("成绩以老师公布为准");
  });
});
