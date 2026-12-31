"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, BarChart3, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AREA_LABEL, TIER_LABEL, type FeatureArea, type FeatureTier } from "@/lib/features/catalog";
import { errorText } from "@/lib/utils/error-text";

interface FeatureRow {
  key: string;
  name: string;
  area: FeatureArea;
  tier: FeatureTier;
  usedWhen: string;
  flag: string | null;
  people: { student: number; teacher: number; admin: number; total: number };
  opens: number;
  actions: Record<string, number>;
  actionLabels: Record<string, string>;
  lastAt: string | null;
  feedback: number;
}

interface AiRow {
  feature: string;
  label: string;
  usedBy: string[];
  calls: number;
  failed: number;
  people: number;
  costUSD: number;
}

interface TroubleRow {
  key: string;
  name: string;
  incidents: number;
  ownIncidents: number;
  failures: number;
  reasons: Array<{ reason: string; signature: string; count: number }>;
  blocked: Array<{ code: string; count: number }>;
  advice: "fix" | "redesign" | "drop" | "not_ours";
  because: string[];
}

interface Report {
  since: string;
  until: string;
  days: number;
  totals: { people: { student: number; teacher: number; admin: number }; events: number; aiCalls: number; aiCostUSD: number; feedback: number };
  features: FeatureRow[];
  ai: AiRow[];
  trouble: TroubleRow[];
  unknownFeatures: Array<{ feature: string; events: number }>;
}

interface PeopleRow {
  userId: string | null;
  name: string | null;
  email: string | null;
  role: string | null;
  total: number;
  actions: Record<string, number>;
  lastAt: string | null;
}

const PERIODS = [7, 14, 30, 90] as const;
const AREAS: FeatureArea[] = ["teacher", "student", "shared", "admin"];
const ROLE_LABEL: Record<string, string> = { student: "学生", teacher: "老师", admin: "管理员" };
const TIER_VARIANT: Record<FeatureTier, "default" | "secondary" | "outline"> = {
  core: "default",
  standard: "secondary",
  experiment: "outline",
};

const ADVICE: Record<TroubleRow["advice"], { label: string; variant: "destructive" | "default" | "secondary" | "outline" }> = {
  redesign: { label: "建议改设计", variant: "destructive" },
  drop: { label: "考虑去掉", variant: "destructive" },
  fix: { label: "留着，修好就行", variant: "secondary" },
  not_ours: { label: "留着，不是它的问题", variant: "outline" },
};

/** 和问题单用同一套说法（.github/scripts/feature_watch_notify.py 的 REASON，测试会核对） */
const REASON: Record<string, string> = {
  quota: "AI 服务账号的余额或额度不够了",
  auth: "AI 服务不认我们的钥匙",
  not_configured: "网站上没有配置好 AI 服务",
  rate_limit: "AI 服务限流，短时间内请求太多",
  provider: "AI 服务报错",
  timeout: "AI 服务在规定时间内没有答完",
  content_blocked: "AI 服务拒绝处理这段内容",
  evidence: "AI 引用的学生原话在对话里找不到",
  format: "AI 返回的内容格式不对",
  missing_data: "批改需要的作答或任务数据缺失",
  attachment: "作业附件读不出来",
  stuck: "处理到一半停住，超过了时限",
  database: "数据库报错",
  stats_wrong: "统计数字和数据库里重算的对不上",
  code: "网站程序出错",
  other: "暂时归不了类",
};

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json().catch(() => null);
  if (!json?.success) throw new Error(json?.error?.message ?? "加载失败");
  return json.data as T;
}

function formatTime(iso: string | null) {
  return iso ? new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
}

function actionText(row: { actions: Record<string, number> }, labels: Record<string, string>) {
  const parts = Object.entries(row.actions)
    .filter(([action]) => action !== "open")
    .map(([action, n]) => `${labels[action] ?? action} ${n}`);
  return parts.length ? parts.join(" · ") : "—";
}

function peopleText(p: FeatureRow["people"]) {
  const parts: string[] = [];
  if (p.student) parts.push(`学生 ${p.student}`);
  if (p.teacher) parts.push(`老师 ${p.teacher}`);
  if (p.admin) parts.push(`管理员 ${p.admin}`);
  return parts.join(" · ");
}

export default function AdminUsagePage() {
  const [days, setDays] = useState<number>(14);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [people, setPeople] = useState<Record<string, PeopleRow[] | "loading" | "error">>({});

  const load = useCallback(async (d: number) => {
    setLoading(true);
    setOpenKey(null);
    setPeople({});
    try {
      setReport(await getJson<Report>(`/api/admin/usage?days=${d}`));
      setErrMsg(null);
    } catch (e) {
      setErrMsg(errorText(e, "加载失败"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [days, load]);

  async function togglePeople(key: string) {
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    setOpenKey(key);
    if (Array.isArray(people[key])) return;
    setPeople((m) => ({ ...m, [key]: "loading" }));
    try {
      const data = await getJson<{ users: PeopleRow[] }>(`/api/admin/usage/${key}?days=${days}`);
      setPeople((m) => ({ ...m, [key]: data.users }));
    } catch {
      setPeople((m) => ({ ...m, [key]: "error" }));
    }
  }

  return (
    <div className="mx-auto max-w-[1280px] space-y-5 pb-10 pt-2 max-md:px-4 xl:px-6">
      <header className="space-y-1">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.15em] text-ink-4">
          <BarChart3 className="size-3.5" />
          功能使用
        </div>
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">哪些功能有人用</h1>
        <p className="text-[13px] text-ink-4">
          只记谁在什么时候用了哪个功能，不记作答和对话内容，只有管理员能看。同一个人 30 分钟内反复打开只算一次。
          试做功能的开放范围在
          <Link href="/admin/features" className="touch-target mx-1 inline-flex items-center text-brand hover:underline">
            试做功能
          </Link>
          里改。
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink-3">统计范围</span>
        {PERIODS.map((d) => (
          <Button key={d} size="sm" variant={days === d ? "default" : "outline"} disabled={loading} onClick={() => setDays(d)}>
            近 {d} 天
          </Button>
        ))}
      </div>

      {errMsg && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="size-4" /> {errMsg}
        </div>
      )}

      {loading && !report ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-4">
          <Loader2 className="size-5 animate-spin" /> 加载中...
        </div>
      ) : report ? (
        <>
          <Card>
            <CardContent className="flex flex-wrap gap-x-8 gap-y-2 py-4 text-[13px] text-ink-3">
              <span>
                用过的学生 <b className="text-ink">{report.totals.people.student}</b> 人
              </span>
              <span>
                老师 <b className="text-ink">{report.totals.people.teacher}</b> 人
              </span>
              <span>
                AI 调用 <b className="text-ink">{report.totals.aiCalls}</b> 次（约 ${report.totals.aiCostUSD.toFixed(2)}）
              </span>
              <span>
                反馈 <b className="text-ink">{report.totals.feedback}</b> 条
              </span>
              <span>
                没人用的功能 <b className="text-ink">{report.features.filter((f) => f.people.total === 0).length}</b> 个
              </span>
            </CardContent>
          </Card>

          {report.trouble.length > 0 && (
            <Card>
              <CardContent className="space-y-2 py-4">
                <h2 className="text-[15px] font-semibold text-ink">要看一看的功能</h2>
                <p className="text-[12px] text-ink-4">
                  这段时间连续出过问题、或同一个提示反复挡住人的功能（最多看近 30 天）。建议按失败和使用数据算出来，留、改还是去掉由你定。
                </p>
                <ul className="divide-y divide-line">
                  {report.trouble.map((t) => (
                    <li key={t.key} className="space-y-0.5 py-2 text-[13px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{t.name}</span>
                        <Badge variant={ADVICE[t.advice].variant}>{ADVICE[t.advice].label}</Badge>
                      </div>
                      <div className="text-ink-3">依据：{t.because.join("；")}。</div>
                      {t.reasons.length > 0 && (
                        <div className="text-ink-4">
                          失败 {t.failures} 次：
                          {t.reasons.map((r) => `${REASON[r.reason] ?? REASON.other}${r.signature ? `（${r.signature}）` : ""} ${r.count} 次`).join("；")}
                        </div>
                      )}
                      {t.blocked.length > 0 && (
                        <div className="text-ink-4">挡住人的提示：{t.blocked.map((b) => `${b.code} ${b.count} 次`).join("；")}</div>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {AREAS.map((area) => {
            const rows = report.features.filter((f) => f.area === area);
            if (rows.length === 0) return null;
            return (
              <Card key={area}>
                <CardContent className="space-y-2 py-4">
                  <h2 className="text-[15px] font-semibold text-ink">{AREA_LABEL[area]}的功能</h2>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-xl text-left text-[13px] wrap-anywhere">
                      <thead className="whitespace-nowrap text-ink-4">
                        <tr>
                          <th className="py-1 pr-4 font-normal">功能</th>
                          <th className="py-1 pr-4 font-normal">用过的人</th>
                          <th className="py-1 pr-4 font-normal">打开</th>
                          <th className="py-1 pr-4 font-normal">主要动作</th>
                          <th className="py-1 pr-4 font-normal">反馈</th>
                          <th className="py-1 pr-4 font-normal">最近一次</th>
                          <th className="py-1 font-normal" />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((f) => {
                          const list = people[f.key];
                          return (
                            <Fragment key={f.key}>
                              <tr className="border-t border-line align-top">
                                <td className="py-2 pr-4">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-ink">{f.name}</span>
                                    <Badge variant={TIER_VARIANT[f.tier]}>{TIER_LABEL[f.tier]}</Badge>
                                  </div>
                                  <div className="mt-0.5 text-[12px] text-ink-4">算用起来：{f.usedWhen}</div>
                                </td>
                                <td className="py-2 pr-4">
                                  {f.people.total === 0 ? (
                                    <span className="whitespace-nowrap text-ink-4">这段时间没人用</span>
                                  ) : (
                                    <>
                                      <b className="text-ink">{f.people.total}</b>
                                      <div className="text-xs text-balance break-keep text-ink-4">{peopleText(f.people)}</div>
                                    </>
                                  )}
                                </td>
                                <td className="py-2 pr-4">{f.opens || "—"}</td>
                                <td className="py-2 pr-4 text-ink-3">{actionText(f, f.actionLabels)}</td>
                                <td className="py-2 pr-4">{f.feedback || "—"}</td>
                                <td className="py-2 pr-4 whitespace-nowrap text-ink-4">{formatTime(f.lastAt)}</td>
                                <td className="py-2 text-right">
                                  {f.people.total > 0 && (
                                    <Button size="xs" variant="ghost" onClick={() => void togglePeople(f.key)}>
                                      {openKey === f.key ? "收起" : "谁用过"}
                                    </Button>
                                  )}
                                </td>
                              </tr>
                              {openKey === f.key && (
                                <tr>
                                  <td colSpan={7} className="bg-paper-alt px-3 py-2">
                                    {list === "loading" || list === undefined ? (
                                      <span className="text-ink-4">加载中...</span>
                                    ) : list === "error" ? (
                                      <span className="text-destructive">名单加载失败，请再点一次</span>
                                    ) : (
                                      <ul className="space-y-1">
                                        {list.map((u) => (
                                          <li key={u.userId ?? "deleted"} className="flex flex-wrap gap-x-3 text-[12.5px]">
                                            <span className="text-ink">{u.name ?? "已删除的账号"}</span>
                                            <span className="text-ink-4">{u.role ? ROLE_LABEL[u.role] ?? u.role : ""}</span>
                                            <span className="text-ink-4">{u.email ?? ""}</span>
                                            <span className="text-ink-3">
                                              打开 {u.actions.open ?? 0} 次
                                              {actionText(u, f.actionLabels) !== "—" ? ` · ${actionText(u, f.actionLabels)}` : ""}
                                            </span>
                                            <span className="text-ink-4">最近 {formatTime(u.lastAt)}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            );
          })}

          <Card>
            <CardContent className="space-y-2 py-4">
              <h2 className="text-[15px] font-semibold text-ink">AI 用在哪</h2>
              <p className="text-[12px] text-ink-4">按 AI 的用途统计；一个用途可能被几个功能共用。费用是按模型价格估算的美元。</p>
              {report.ai.length === 0 ? (
                <p className="text-[13px] text-ink-4">这段时间没有 AI 调用。</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-xl text-left text-[13px]">
                    <thead className="whitespace-nowrap text-ink-4">
                      <tr>
                        <th className="py-1 pr-4 font-normal">用途</th>
                        <th className="py-1 pr-4 font-normal">用在</th>
                        <th className="py-1 pr-4 font-normal">调用</th>
                        <th className="py-1 pr-4 font-normal">失败</th>
                        <th className="py-1 pr-4 font-normal">人数</th>
                        <th className="py-1 font-normal">费用</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.ai.map((r) => (
                        <tr key={r.feature} className="border-t border-line">
                          <td className="py-1.5 pr-4 text-ink">{r.label}</td>
                          <td className="py-1.5 pr-4 text-ink-4">{r.usedBy.join("、") || "—"}</td>
                          <td className="py-1.5 pr-4">{r.calls}</td>
                          <td className="py-1.5 pr-4">{r.failed || "—"}</td>
                          <td className="py-1.5 pr-4">{r.people}</td>
                          <td className="py-1.5">${r.costUSD.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {report.unknownFeatures.length > 0 && (
            <p className="text-[12px] text-ink-4">
              另有 {report.unknownFeatures.reduce((n, u) => n + u.events, 0)} 条记录属于目录里已经没有的功能（
              {report.unknownFeatures.map((u) => u.feature).join("、")}），可能是改名前的旧记录。
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}
