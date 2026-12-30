import Link from "next/link";

export const metadata = { title: "使用条款 · 灵析" };

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-10 text-base leading-7 text-ink-2 sm:py-16">
      <Link href="/login" className="text-sm text-brand underline underline-offset-4">返回登录</Link>
      <h1 className="mb-4 mt-6 text-3xl font-semibold text-ink">灵析使用条款</h1>
      <p>灵析供老师和学生开展课堂教学、模拟练习、作业批改与学情分析。请使用自己的账号，妥善保管登录信息。</p>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">练习与成绩</h2>
      <p>
        模拟客户和学习伙伴的回答可能有误，请结合课程材料核对。练习中的理财方案仅用于教学，请勿据此进行实际交易。
      </p>
      <p className="mt-3 rounded-xl bg-brand-soft p-4 text-ink">
        AI 初评仅供参考，成绩以老师公布为准。请老师在公布前核对作答、评分依据和评语。
      </p>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">使用时请遵守</h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>按课堂要求独立完成作答，不冒用他人身份、代交作业或伪造学习记录。</li>
        <li>只上传有权使用的材料。不得擅自公开他人的作答、成绩、对话或个人资料。</li>
        <li>请用虚构案例，不要填写证件号、手机号、银行卡号等敏感信息。</li>
        <li>不得绕过访问限制、干扰系统运行、篡改成绩或读取未经授权的数据。</li>
      </ul>
      <p className="mt-8">
        关于账号、作答、反馈和 AI 处理的数据范围，请阅读
        <Link href="/privacy" className="text-brand underline underline-offset-4">隐私政策</Link>。
      </p>
    </main>
  );
}
