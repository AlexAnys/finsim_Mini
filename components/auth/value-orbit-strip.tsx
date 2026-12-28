const VALUES = [
  {
    title: "连接",
    body: "汇聚学生信号，形成师生理解通路。",
  },
  {
    title: "探索",
    body: "从课堂反馈中发现未被说出的困惑。",
  },
  {
    title: "成长",
    body: "让每次教学反馈都成为下一步行动。",
  },
];

export function ValueOrbitStrip() {
  return (
    <section className="auth-fade-up auth-fade-up-delay-2 relative mt-12">
      <div className="absolute left-[15px] top-6 bottom-6 w-px bg-[var(--line-soft)] md:left-0 md:right-0 md:top-[15px] md:bottom-auto md:h-px md:w-auto" />
      <div className="relative grid gap-5 md:grid-cols-3 md:gap-4">
        {VALUES.map((item) => (
          <div key={item.title} className="relative flex gap-3 md:block md:text-center">
            <span
              className="relative z-10 block h-8 w-8 shrink-0 rounded-full border md:mx-auto"
              style={{
                borderColor: "rgba(23,39,95,0.12)",
                background:
                  "radial-gradient(circle, var(--brand-cyan) 0 4px, rgba(18,214,214,0.1) 4.5px, var(--bg-soft) 5px)",
                boxShadow: "0 0 14px var(--glow-cyan)",
              }}
            />
            <div>
              <h2 className="text-[13px] font-semibold text-[var(--brand-navy)]">
                {item.title}
              </h2>
              <p className="mt-1 max-w-[210px] text-xs leading-5 text-balance text-text-muted md:mx-auto">
                {item.body}
              </p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
