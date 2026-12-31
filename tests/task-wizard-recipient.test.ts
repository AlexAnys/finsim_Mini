import { createElement, useEffect, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { TaskWizardModal } from "@/components/teacher-course-edit/task-wizard-modal";

// Node 渲染没有弹窗挂载点。直接渲染内容，按按钮文字调用向导绑定的处理函数。
vi.mock("@/components/ui/dialog", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui/dialog")>(),
  DialogContent: ({ children }: { children: ReactNode }) => children,
}));
const button = vi.hoisted(() => vi.fn<(props: {
  children: ReactNode; disabled?: boolean; onClick?: () => Promise<void>;
}) => null>().mockReturnValue(null));
vi.mock("@/components/ui/button", () => ({ Button: button }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/hooks/use-feature", () => ({ useFeature: () => false }));
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(), useEffect: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function openDraft(recipientName: string | null) {
  const request = vi.fn(async () => Response.json({ success: true, data: { id: "draft" } }));
  vi.stubGlobal("fetch", request);
  // 服务端渲染不会运行 effect，主动执行一次草稿恢复，让真实表单进入第 4 步。
  vi.mocked(useEffect).mockImplementationOnce((restoreDraft) => { restoreDraft(); });
  renderToStaticMarkup(createElement(TaskWizardModal, {
    open: true, recipientName, classCount: 1, onClose: vi.fn(), onSuccess: vi.fn(),
    context: { courseId: "course", chapterId: "chapter", sectionId: "section", slot: "pre", classId: "legacy" },
    initialDraft: {
      id: "draft", status: "ready", title: "练习", description: "说明", taskType: "subjective",
      draftPayload: { form: {
        taskName: "练习", description: "说明", taskType: "subjective", prompt: "请说明理由",
        scoringCriteria: [{ name: "完整性", maxPoints: 10, description: "" }],
      } },
    },
  }));
  return request;
}

async function click(label: string) {
  const [props] = button.mock.calls.find(([p]) => renderToStaticMarkup(p.children).includes(label)) ?? [];
  if (!props?.onClick || props.disabled) throw new Error(`找不到可点击的「${label}」`);
  await props.onClick();
}

it.each([null, ""])("有旧班级 ID 但班级名为 %j 时拦下发布，仍能保存草稿", async (name) => {
  const request = openDraft(name);
  await click("创建并发布");
  expect(request).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("没有读到接收班级，请关闭后在课程页检查班级");

  await click("保存草稿");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/api/lms/task-build-drafts/draft", expect.objectContaining({ method: "PATCH" }));
  expect(toast.success).toHaveBeenCalledWith("草稿已保存，待审核发布");
});

it("读到班级名时，同一份草稿可正常发布", async () => {
  const request = openDraft("演示一班");
  await click("创建并发布");
  expect(request).toHaveBeenCalledWith("/api/lms/task-instances/with-task", expect.objectContaining({ method: "POST" }));
});
