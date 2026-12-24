"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Plug, Save, SlidersHorizontal, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/utils/error-text";

interface ToolSetting {
  key: string;
  label: string;
  category: string;
  description: string;
  basePromptPreview: string;
  defaultModel: string;
  provider: string;
  model: string;
  thinking: "disabled" | "enabled";
  thinkingSupported: boolean;
  providerConfigured: boolean;
  temperature: number | null;
  systemPromptSuffix: string;
  enableSearch: boolean;
  strictness: string;
  outputStyle: string;
}

interface ModelOption {
  provider: string;
  value: string;
  label: string;
  description: string;
}

interface ProviderOption {
  value: string;
  label: string;
  description: string;
}

export function SettingsTab() {
  const [tools, setTools] = useState<ToolSetting[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; message: string; latencyMs?: number }>>({});

  useEffect(() => {
    load();
  }, []);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/ai/tool-settings");
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "加载 AI 设置失败");
        return;
      }
      setTools(json.data.tools || []);
      setModels(json.data.modelOptions || []);
      setProviders(json.data.providerOptions || []);
    } finally {
      setLoading(false);
    }
  }

  function updateTool(key: string, patch: Partial<ToolSetting>) {
    setTools((current) => current.map((tool) => (tool.key === key ? { ...tool, ...patch } : tool)));
  }

  async function save(tool: ToolSetting) {
    setSavingKey(tool.key);
    try {
      const res = await fetch("/api/ai/tool-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toolKey: tool.key,
          provider: tool.provider,
          model: tool.model,
          thinking: tool.thinking,
          temperature: tool.temperature,
          systemPromptSuffix: tool.systemPromptSuffix,
          enableSearch: false,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "保存失败");
        return;
      }
      toast.success(`${tool.label} 设置已保存`);
      await load();
    } finally {
      setSavingKey(null);
    }
  }

  async function testConnection(tool: ToolSetting) {
    setTestingKey(tool.key);
    setTestResult((prev) => ({ ...prev, [tool.key]: { ok: false, message: "测试中..." } }));
    try {
      const res = await fetch("/api/ai/tool-settings/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toolKey: tool.key, provider: tool.provider, model: tool.model, thinking: tool.thinking }),
      });
      const json = await res.json();
      if (!json.success) {
        const msg = json.error?.message || "测试失败";
        setTestResult((prev) => ({ ...prev, [tool.key]: { ok: false, message: msg } }));
        toast.error(`${tool.label} 测试失败：${msg}`);
        return;
      }
      const latencyMs = json.data?.latencyMs;
      setTestResult((prev) => ({
        ...prev,
        [tool.key]: { ok: true, message: `连通正常：${json.data.providerName} / ${json.data.effectiveModel}（${latencyMs ?? "?"} ms）`, latencyMs },
      }));
      toast.success(`${tool.label} 连通正常（${latencyMs ?? "?"} ms）`);
    } catch (err) {
      const msg = errorText(err, "测试失败");
      setTestResult((prev) => ({ ...prev, [tool.key]: { ok: false, message: msg } }));
      toast.error(`${tool.label} 测试失败：${msg}`);
    } finally {
      setTestingKey(null);
    }
  }

  const grouped = tools.reduce<Record<string, ToolSetting[]>>((acc, tool) => {
    acc[tool.category] ||= [];
    acc[tool.category].push(tool);
    return acc;
  }, {});

  if (loading) {
    return (
      <div className="flex min-h-[360px] items-center justify-center text-ink-4">
        <Loader2 className="mr-2 size-4 animate-spin" />
        加载 AI 设置...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold text-brand">AI 设置</p>
          <h2 className="mt-1 text-[22px] font-bold tracking-[-0.02em] text-ink">平台 AI 能力配置</h2>
          <p className="mt-2 max-w-2xl text-sm text-ink-4">
            配置模型与工具提示词；未单独保存的工具使用系统默认。当前未接入联网搜索。
          </p>
        </div>
        <Badge variant="outline">搜索未启用 · AI 不会联网搜索</Badge>
      </div>

      {Object.entries(grouped).map(([category, items]) => (
        <div key={category} className="space-y-3">
          <div className="text-sm font-semibold text-ink-3">{category}</div>
          <div className="grid gap-4 lg:grid-cols-2">
            {items.map((tool) => (
              <Card key={tool.key} className="border-line bg-surface shadow-fs">
                <CardHeader className="pb-3">
                  <div className="space-y-2">
                    <CardTitle className="flex items-center justify-between gap-3 text-lg">
                      <span className="flex items-center gap-2">
                        <SlidersHorizontal className="size-4 text-brand" />
                        {tool.label}
                      </span>
                      <Badge variant="outline">{tool.model || tool.defaultModel}</Badge>
                    </CardTitle>
                    <p className="text-sm leading-relaxed text-ink-4">{tool.description}</p>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label>服务商</Label>
                      <Select value={tool.provider} onValueChange={(value) => updateTool(tool.key, {
                        provider: value,
                        model: models.find((model) => model.provider === value)?.value || "",
                        thinking: "disabled",
                        thinkingSupported: ["mimo", "qwen", "deepseek"].includes(value) && ["simulationGrading", "quizGrade", "subjectiveGrade", "lessonPolish", "ideologyMining"].includes(tool.key),
                      })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {providers.map((provider) => (
                            <SelectItem key={provider.value} value={provider.value}>
                              {provider.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>模型</Label>
                      <Select value={tool.model} onValueChange={(value) => updateTool(tool.key, { model: value })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {models.filter((model) => model.provider === tool.provider).map((model) => (
                            <SelectItem key={model.value} value={model.value}>
                              {model.label} · {model.value}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {tool.thinkingSupported ? (
                    <div className="flex items-center justify-between rounded-lg border border-line p-3">
                      <div><div className="text-sm font-medium">增强推理</div><p className="text-xs text-ink-4">可能增加等待时间。</p></div>
                      <Switch checked={tool.thinking === "enabled"} onCheckedChange={(checked) => updateTool(tool.key, { thinking: checked ? "enabled" : "disabled" })} />
                    </div>
                  ) : <p className="text-xs text-ink-4">此功能或模型采用固定推理模式。</p>}

                  <div className="space-y-2">
                    <Label>基础系统提示词</Label>
                    <div className="max-h-44 overflow-y-auto rounded-lg border border-line bg-paper-alt p-3 text-xs leading-6 text-ink-3">
                      <pre className="whitespace-pre-wrap font-sans">{tool.basePromptPreview}</pre>
                    </div>
                    <p className="text-xs text-ink-4">
                      运行时还会叠加课程、任务、学生提交等上下文；下面的补充提示词会追加在基础模板之后。
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label>提示词补充</Label>
                    <Textarea
                      value={tool.systemPromptSuffix}
                      onChange={(event) => updateTool(tool.key, { systemPromptSuffix: event.target.value })}
                      placeholder="例如：输出面向中职学生，语言朴素；批改时不确定要标记疑点。"
                      rows={3}
                    />
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <Button onClick={() => save(tool)} disabled={savingKey === tool.key}>
                      {savingKey === tool.key ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}
                      保存
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => testConnection(tool)}
                      disabled={testingKey === tool.key}
                      title="真的调用一次，看这个服务商和模型能不能用"
                    >
                      {testingKey === tool.key ? (
                        <Loader2 className="mr-2 size-4 animate-spin" />
                      ) : (
                        <Plug className="mr-2 size-4" />
                      )}
                      测试连接
                    </Button>
                    {testResult[tool.key] ? (
                      <span
                        className={`inline-flex items-center gap-1 text-xs ${
                          testResult[tool.key].ok ? "text-success" : "text-danger"
                        }`}
                      >
                        {testResult[tool.key].ok ? (
                          <CheckCircle2 className="size-3.5" />
                        ) : (
                          <XCircle className="size-3.5" />
                        )}
                        {testResult[tool.key].message}
                      </span>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
