import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertDialog, AlertDialogAction } from "@/components/ui/alert-dialog";

const classes = (props: Parameters<typeof AlertDialogAction>[0]) =>
  renderToStaticMarkup(createElement(AlertDialog, { open: true }, createElement(AlertDialogAction, props, "删除"))).match(/class="([^"]*)"/)![1].split(" ");

describe("确认按钮的颜色", () => {
  it("会丢东西的是红底白字，不再混进默认的深蓝", () => {
    const danger = classes({ variant: "destructive" });
    expect(danger).toEqual(expect.arrayContaining(["bg-destructive", "text-white"]));
    expect(danger).not.toContain("bg-primary");
    expect(classes({})).toContain("bg-primary");
  });

  it("不能再用 className 写颜色：写了类型检查就不过", () => {
    // @ts-expect-error className 盖不过按钮自己的颜色，所以不收
    const wrong: Parameters<typeof AlertDialogAction>[0] = { className: "bg-destructive" };
    expect(classes({ ...wrong, variant: "destructive" })).not.toContain("bg-primary");
  });
});
