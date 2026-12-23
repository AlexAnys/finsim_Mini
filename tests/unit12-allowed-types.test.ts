import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import {
  normalizeAllowedTypes,
  DEFAULT_ALLOWED_EXTENSIONS,
  SubjectiveRunner,
  uploadTimeoutMs,
} from "@/components/subjective/subjective-runner";
import { attachmentExtensions, toggleAttachmentType } from "@/lib/utils/task-attachment-types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("normalizeAllowedTypes", () => {
  it("returns default fallback when input is undefined", () => {
    expect(normalizeAllowedTypes(undefined)).toEqual(DEFAULT_ALLOWED_EXTENSIONS);
  });

  it("returns default fallback when input is empty array", () => {
    expect(normalizeAllowedTypes([])).toEqual(DEFAULT_ALLOWED_EXTENSIONS);
  });

  it("normalizes case + trim", () => {
    expect(normalizeAllowedTypes(["PDF", "  JPG  ", "Docx"])).toEqual([
      "pdf",
      "jpg",
      "docx",
    ]);
  });

  it("strips leading dot", () => {
    expect(normalizeAllowedTypes([".pdf", ".docx"])).toEqual(["pdf", "docx"]);
  });

  it("teacher 限定 pdf only → 不接受 docx", () => {
    const allowed = normalizeAllowedTypes(["pdf"]);
    expect(allowed.includes("docx")).toBe(false);
    expect(allowed.includes("pdf")).toBe(true);
  });

  it("teacher 允许 pdf+docx+jpg → 三种都通过", () => {
    const allowed = normalizeAllowedTypes(["pdf", "docx", "jpg"]);
    expect(allowed).toEqual(["pdf", "docx", "jpg"]);
  });

  it("filters empty entries after normalization", () => {
    expect(normalizeAllowedTypes(["", "  ", "pdf"])).toEqual(["pdf"]);
  });
});

describe("主观题附件类型", () => {
  it("老师在「编辑已发布设置」里勾「图片」，学生的 png、jpg、jpeg 都交得上", () => {
    expect(attachmentExtensions(["image"])).toEqual(["png", "jpg", "jpeg"]);
  });

  it("只允许 jpg 时，手机拍出来的 .jpeg 也能交", () => {
    expect(attachmentExtensions(["pdf", ".JPG"])).toEqual(["pdf", "jpg", "jpeg"]);
  });

  it("没允许的类型不会被放进来", () => {
    expect(attachmentExtensions(["pdf"])).toEqual(["pdf"]);
    expect(attachmentExtensions(undefined)).toEqual([]);
  });

  it("勾选和取消「图片」一次管全，其他类型不动", () => {
    const wizard = ["pdf", "docx", "png", "jpg"];
    const off = toggleAttachmentType(wizard, "image");
    expect(off).toEqual(["pdf", "docx"]);
    expect(toggleAttachmentType(off, "image")).toEqual(["pdf", "docx", "png", "jpg", "jpeg"]);
    expect(toggleAttachmentType(off, "pdf")).toEqual(["docx"]);
  });

  it("手机上不强制开相机，学生能从相册和文件里选；老师允许图片时 png、jpg、jpeg 都选得到", () => {
    const page = renderToStaticMarkup(createElement(SubjectiveRunner, {
      taskConfig: { prompt: "写一份方案", allowAttachment: true, allowedTypes: ["image"] } as never,
      taskId: "t1", taskInstanceId: "i1", taskName: "方案", userId: "u1",
    }));
    const input = page.match(/<input[^>]*type="file"[^>]*>/)?.[0];
    expect(input).toContain('accept=".png,.jpg,.jpeg"');
    expect(input).not.toContain("capture");
  });

  it("上传卡住会自己停下，不会一直占着「提交」按钮", () => {
    const runner = fs.readFileSync("components/subjective/subjective-runner.tsx", "utf8");
    expect(runner).toContain("signal: stop.signal");
    expect(runner).toMatch(/setTimeout\(\(\) => stop\.abort\(\), uploadTimeoutMs\(file\.size\)\)/);
    // 大文件等得久一点：20MB 等 12 分钟，慢到每秒 30KB 也传得完
    expect(uploadTimeoutMs(200_000) / 60_000).toBeCloseTo(2.1, 1);
    expect(uploadTimeoutMs(20 * 1024 * 1024) / 60_000).toBe(12);
  });
});
