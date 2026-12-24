"use client";

import { useEffect, useState } from "react";
import { AlertCircle, FlaskConical, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/utils/error-text";

type Rollout = "off" | "users" | "all";

interface FeatureRow {
  key: string;
  name: string;
  description: string;
  completeUse: string;
  actionLabels: Record<string, string>;
  rollout: Rollout;
  paused: boolean;
  updatedAt: string | null;
  grants: Array<{ userId: string; name: string; email: string; role: string; note: string | null }>;
  usage: {
    totalEvents: number;
    users: Array<{
      userId: string | null;
      name: string | null;
      email: string | null;
      role: string | null;
      total: number;
      actions: Record<string, number>;
      lastAt: string | null;
    }>;
  };
}

const ROLLOUT_LABEL: Record<Rollout, string> = { off: "关闭", users: "只给名单里的人", all: "所有人" };
const ROLE_LABEL: Record<string, string> = { student: "学生", teacher: "老师", admin: "管理员" };

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!json?.success) throw new Error(json?.error?.message ?? "操作失败");
  return json.data;
}

export default function AdminFeaturesPage() {
  const [rows, setRows] = useState<FeatureRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  async function load() {
    setLoading(true);
    try {
      const data = await call("/api/admin/features", "GET");
      setRows(data.features as FeatureRow[]);
      setErrMsg(null);
    } catch (e) {
      setErrMsg(errorText(e, "加载失败"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusyKey(key);
    try {
      await fn();
      await load();
    } catch (e) {
      setErrMsg(errorText(e, "操作失败"));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1280px] space-y-5 px-4 pb-10 pt-2 lg:px-6">
      <header>
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.15em] text-ochre">
          <FlaskConical className="size-3.5" />
          试做功能
        </div>
        <h1 className="mt-1 text-[26px] font-bold leading-tight tracking-tight text-ink">先给谁用、用得怎么样</h1>
        <p className="mt-1 text-[13px] text-ink-4">
          新功能先只开给提出的老师，用熟、反馈好再开给所有人。这里的改动 1 分钟内对所有人生效，不需要重新上线。
        </p>
      </header>

      {errMsg && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertCircle className="size-4" /> {errMsg}
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-4">
          <Loader2 className="size-5 animate-spin" /> 加载中...
        </div>
      ) : (
        rows.map((f) => (
          <Card key={f.key}>
            <CardContent className="space-y-4 py-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-[17px] font-semibold text-ink">{f.name}</h2>
                  <p className="text-[13px] text-ink-3">{f.description}</p>
                  <p className="text-[12px] text-ink-4">完整用一次：{f.completeUse}</p>
                </div>
                <Badge variant={f.paused ? "destructive" : f.rollout === "off" ? "outline" : "secondary"}>
                  {f.paused ? "已紧急停用" : ROLLOUT_LABEL[f.rollout]}
                </Badge>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] text-ink-3">开放范围</span>
                {(Object.keys(ROLLOUT_LABEL) as Rollout[]).map((r) => (
                  <Button
                    key={r}
                    size="sm"
                    variant={f.rollout === r ? "default" : "outline"}
                    disabled={busyKey === f.key}
                    onClick={() => act(f.key, () => call(`/api/admin/features/${f.key}`, "PATCH", { rollout: r }))}
                  >
                    {ROLLOUT_LABEL[r]}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant={f.paused ? "outline" : "destructive"}
                  className="ml-auto"
                  disabled={busyKey === f.key}
                  onClick={() => act(f.key, () => call(`/api/admin/features/${f.key}`, "PATCH", { paused: !f.paused }))}
                >
                  {f.paused ? "恢复" : "紧急停用"}
                </Button>
              </div>
              <p className="text-[12px] text-ink-4">
                紧急停用：1 分钟内所有人都看不到这个功能，已经发出去的内容按功能的设计先收起；数据不删，恢复后原样可见。
              </p>

              <section className="space-y-2">
                <h3 className="text-[13px] font-semibold text-ink-2">名单（{f.grants.length} 人）</h3>
                {f.rollout === "off" && f.grants.length > 0 && (
                  <p className="text-[12px] text-ochre">开放范围是“关闭”，名单里的人现在也看不到。</p>
                )}
                {f.grants.map((g) => (
                  <div key={g.userId} className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-ink">{g.name}</span>
                    <span className="text-ink-4">{g.email}</span>
                    {g.note && <Badge variant="outline">{g.note}</Badge>}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busyKey === f.key}
                      onClick={() =>
                        act(f.key, () => call(`/api/admin/features/${f.key}/grants/${g.userId}`, "DELETE"))
                      }
                    >
                      移除
                    </Button>
                  </div>
                ))}
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const email = (emails[f.key] ?? "").trim();
                    if (!email) return;
                    void act(f.key, async () => {
                      await call(`/api/admin/features/${f.key}/grants`, "POST", {
                        email,
                        note: notes[f.key]?.trim() || undefined,
                      });
                      setEmails((m) => ({ ...m, [f.key]: "" }));
                      setNotes((m) => ({ ...m, [f.key]: "" }));
                    });
                  }}
                >
                  <Input
                    aria-label="老师的登录邮箱"
                    placeholder="老师的登录邮箱"
                    className="h-8 w-60"
                    value={emails[f.key] ?? ""}
                    onChange={(e) => setEmails((m) => ({ ...m, [f.key]: e.target.value }))}
                  />
                  <Input
                    aria-label="备注"
                    placeholder="备注，如：提出者"
                    className="h-8 w-44"
                    value={notes[f.key] ?? ""}
                    onChange={(e) => setNotes((m) => ({ ...m, [f.key]: e.target.value }))}
                  />
                  <Button size="sm" type="submit" disabled={busyKey === f.key}>
                    加入名单
                  </Button>
                </form>
              </section>

              <section className="space-y-2">
                <h3 className="text-[13px] font-semibold text-ink-2">近 30 天使用（{f.usage.totalEvents} 次）</h3>
                {f.usage.users.length === 0 ? (
                  <p className="text-[13px] text-ink-4">还没有人用过。</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead className="text-ink-4">
                        <tr>
                          <th className="py-1 pr-4 font-normal">谁</th>
                          <th className="py-1 pr-4 font-normal">次数</th>
                          <th className="py-1 pr-4 font-normal">各步骤</th>
                          <th className="py-1 font-normal">最近一次</th>
                        </tr>
                      </thead>
                      <tbody>
                        {f.usage.users.map((u) => (
                          <tr key={u.userId ?? "anon"} className="border-t border-line">
                            <td className="py-1.5 pr-4">
                              {u.name ?? "已删除的账号"}
                              {u.role && <span className="ml-1 text-ink-4">{ROLE_LABEL[u.role] ?? u.role}</span>}
                            </td>
                            <td className="py-1.5 pr-4">{u.total}</td>
                            <td className="py-1.5 pr-4 text-ink-3">
                              {Object.entries(u.actions)
                                .map(([a, n]) => `${f.actionLabels[a] ?? a} ${n}`)
                                .join(" · ")}
                            </td>
                            <td className="py-1.5 text-ink-4">
                              {u.lastAt ? new Date(u.lastAt).toLocaleString("zh-CN") : "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
