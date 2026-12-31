import Link from "next/link";
import { policyFacts } from "@/lib/legal/policy-facts";

export const metadata = { title: "隐私政策 · 灵析" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-10 text-base leading-7 text-ink-2 sm:py-16">
      <Link href="/login" className="text-sm text-brand underline underline-offset-4">返回登录</Link>
      <h1 className="mb-4 mt-6 text-3xl font-semibold text-ink">灵析隐私政策</h1>
      <p className="rounded-xl bg-brand-soft p-4 text-ink">
        课堂练习请使用虚构的客户资料。请勿在作答、提问、对话、附件或反馈中填写本人或他人的证件号、手机号、银行卡号。
      </p>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">记录哪些信息</h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>为识别账号和安排课程，系统会记录姓名、邮箱、角色、所属班级和登录信息。</li>
        <li>为开展教学和批改，系统会保存课程资料、任务作答、模拟对话、附件、成绩与评语，以及向学习伙伴提出的问题和收到的回复。</li>
        <li>为了解功能使用情况和排查故障，系统会记录使用时间、使用的功能、AI 调用情况和报错信息。</li>
        <li>提交反馈时会附上浏览器信息、近期报错和当前页面截图。截图可能包含打开的弹窗，截图失败或过大时会省略。请先收起含有私人信息的内容，再打开反馈。</li>
      </ul>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">谁能看到这些信息</h2>
      <p>
        学生可以查看自己的作答以及已公布的成绩和评语。授课和协作老师可以在所负责的课程、班级或任务范围内查看学生提交、批改结果和相关学习伙伴提问。
        管理员可按管理权限查看账号、教学记录、功能使用记录、反馈和审计信息。
      </p>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">使用 AI 时会发送什么</h2>
      <p>
        模拟对话、批改、答疑和课程资料处理会将完成任务所需的对话、作答、问题、资料内容或附件中的文字、图片发送给 AI 服务商。使用语音输入时，相关音频会用于转写。
      </p>
      <p className="mt-3">
        生成本周洞察、任务洞察、共性问题和教学建议时，系统会在发送前对数据做去标识化。系统用临时代号代替学生和提交的标识，并替换评语、对话片段中能匹配到的学生姓名。模型仍会收到分析所需的分数、评语片段、课程和班级信息。老师查看结果时，系统会在本地把代号换回姓名。
      </p>
      <p className="mt-3">
        单字名、昵称、简称和名册外的姓名可能无法识别。老师在 AI 设置里填写的补充要求会原样发送，请避免写入个人信息。
      </p>
      <p className="mt-3">学习伙伴提问汇总会发送问题原文，不附学生姓名。</p>

      <h2 className="mb-2 mt-8 text-xl font-semibold text-ink">运营与数据保存</h2>
      <dl className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
        {Object.entries(policyFacts).map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
            <dt className="font-medium text-ink">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Link href="/terms" className="mt-8 inline-block text-brand underline underline-offset-4">阅读使用条款</Link>
    </main>
  );
}
