import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { ContentBlockRow } from "@/components/course-detail/content-block-row";
import {
  computeChapterStatus,
  computeSectionState,
  computeSectionStatusLine,
  formatDueLabel,
  transformSectionBlocks,
  transformSectionTasks,
  type DashboardTaskState,
  type RawSection,
  type RawContentBlock,
} from "@/lib/utils/course-detail-transform";

function makeSection(override: Partial<RawSection> = {}): RawSection {
  return {
    id: "sec-1",
    title: "小节 A",
    order: 0,
    contentBlocks: [],
    taskInstances: [],
    ...override,
  };
}

function makeBlock(override: Partial<RawContentBlock> = {}): RawContentBlock {
  return {
    id: `b-${Math.random().toString(36).slice(2, 8)}`,
    blockType: "markdown",
    slot: "pre",
    order: 0,
    data: null,
    ...override,
  };
}

describe("formatDueLabel", () => {
  const now = new Date("2026-04-23T10:00:00");
  it("marks overdue", () => {
    expect(formatDueLabel("2026-04-20T10:00:00", now)).toBe("已过期");
  });
  it("same-day under 24h shows '今晚 HH:MM'", () => {
    expect(formatDueLabel("2026-04-23T22:30:00", now)).toBe("今晚 22:30");
  });
  it("next-day within 24h shows '明天 HH:MM'", () => {
    expect(formatDueLabel("2026-04-24T09:00:00", now)).toBe("明天 09:00");
  });
  it("2-7 days shows 'N 天后'", () => {
    expect(formatDueLabel("2026-04-26T10:00:00", now)).toBe("3 天后");
  });
});

describe("transformSectionBlocks", () => {
  it("maps 6 ContentBlockType values + fallbacks custom for unknown", () => {
    const blocks = [
      makeBlock({ blockType: "markdown" }),
      makeBlock({ blockType: "resource" }),
      makeBlock({ blockType: "simulation_config" }),
      makeBlock({ blockType: "quiz" }),
      makeBlock({ blockType: "subjective" }),
      makeBlock({ blockType: "custom" }),
      makeBlock({ blockType: "unknown-type" }),
    ];
    const r = transformSectionBlocks(blocks);
    expect(r.map((b) => b.kind)).toEqual([
      "markdown",
      "resource",
      "simulation_config",
      "quiz",
      "subjective",
      "custom",
      "custom",
    ]);
  });

  it("extracts title from data.title/label/name with fallback label", () => {
    const blocks = [
      makeBlock({ blockType: "markdown", data: { title: "讲义一" } }),
      makeBlock({ blockType: "resource", data: { label: "PDF 链接" } }),
      makeBlock({ blockType: "quiz", data: {} }),
    ];
    const r = transformSectionBlocks(blocks);
    expect(r[0].title).toBe("讲义一");
    expect(r[1].title).toBe("PDF 链接");
    expect(r[2].title).toBe("测验题");
  });

  it("老师填的链接学生点得开，漏写 https:// 也行；不是网址的不给点，也不写「链接」", () => {
    const open = (url: string) => transformSectionBlocks([makeBlock({ blockType: "resource", data: { title: "课件", url } })])[0];
    expect(open(" https://example.com/a.pdf ")).toMatchObject({ href: "https://example.com/a.pdf", meta: "链接" });
    expect(open("www.example.com/a.pdf")).toMatchObject({ href: "https://www.example.com/a.pdf", meta: "链接" });
    expect(open("example.com/课件.pdf").href).toContain("https://example.com/");
    for (const url of ["javascript:alert(1)", "第三章课件", "第三章.pdf", "", "mailto:a@example.com"]) {
      expect(open(url)).toMatchObject({ href: undefined, meta: null });
    }
  });

  it("从网盘整段粘过来的：网址能点，提取码也看得到；不是网址的字原样给学生看", () => {
    const open = (url: string) => transformSectionBlocks([makeBlock({ blockType: "resource", data: { title: "课件", description: "第 3 章", url } })])[0];
    expect(open("链接: https://pan.baidu.com/s/1abc?pwd=1234 提取码: 1234")).toMatchObject({ href: "https://pan.baidu.com/s/1abc?pwd=1234", body: "第 3 章\n\n提取码: 1234" });
    expect(open("https://pan.baidu.com/s/1abc，提取码1234")).toMatchObject({ href: "https://pan.baidu.com/s/1abc", body: "第 3 章\n\n提取码1234" });
    expect(open("https://pan.baidu.com/s/1abc提取码1234")).toMatchObject({ href: "https://pan.baidu.com/s/1abc", body: "第 3 章\n\n提取码1234" });
    // 网址里带中文的整条都要留着，不能截成首页
    for (const url of ["https://example.com/课件.pdf", "https://a.com/第三章/a.pdf", "https://a.com/f?name=第三章&v=2", "https://a.com/密码学导论.pdf"]) {
      expect(open(url)).toMatchObject({ href: new URL(url).href, body: "第 3 章" });
    }
    expect(open("<https://example.com/a.pdf>")).toMatchObject({ href: "https://example.com/a.pdf", body: "第 3 章" });
    expect(open("课件在班级群文件里")).toMatchObject({ href: undefined, body: "第 3 章\n\n课件在班级群文件里" });
  });

  it("学生看得到讲义正文和资源说明；其他类型里老师的备注不显示", () => {
    const [lecture, resource, custom, empty] = transformSectionBlocks([
      makeBlock({ blockType: "markdown", data: { title: "讲义一", content: "# 复利\n- 本金\n" } }),
      makeBlock({ blockType: "resource", data: { title: "课件", description: "第 3 章" } }),
      makeBlock({ blockType: "custom", data: { description: "老师自己的备注" } }),
      makeBlock({ blockType: "markdown", data: {} }),
    ]);
    expect([lecture.body, resource.body, custom.body, empty.body]).toEqual(["# 复利\n- 本金", "第 3 章", null, null]);
  });

  it("normalizes slot to 'post' if missing/invalid", () => {
    const blocks = [
      makeBlock({ slot: "" as unknown as string }),
      makeBlock({ slot: "pre" }),
      makeBlock({ slot: "in" }),
      makeBlock({ slot: "post" }),
    ];
    const r = transformSectionBlocks(blocks);
    expect(r[0].slot).toBe("post");
    expect(r[1].slot).toBe("pre");
    expect(r[2].slot).toBe("in");
    expect(r[3].slot).toBe("post");
  });
});

describe("computeSectionState 完成数", () => {
  it("交了还在批改的也算完成，和「我的课程」卡片一致", () => {
    const task = (id: string) => ({ id, taskType: "quiz", status: "published", dueAt: "2026-05-01T00:00:00", slot: "post" });
    const states = new Map<string, DashboardTaskState>(["submitted", "grading", "graded", "failed", "todo", "overdue"].map(
      (studentStatus) => [studentStatus, { id: studentStatus, studentStatus, canSubmit: true }]));
    const section = makeSection({ taskInstances: [...states.keys()].map(task) });
    expect(computeSectionState(0, section, states, null)).toMatchObject({ taskCount: 6, completedTaskCount: 4 });
  });
});

describe("老师填的链接，网址到哪里为止", () => {
  const PAN = "https://pan.baidu.com/s/1abc";
  const open = (url: string) => transformSectionBlocks([makeBlock({ blockType: "resource", data: { title: "课件", url } })])[0];

  // [老师填的, 学生点开的地址, 地址以外学生还看得到的字]
  it.each<[string, string, string | null]>([
    // 网址后面接着写提取码：地址不带上它，也不能把它弄丢
    [`${PAN}, 提取码: 1234`, PAN, "提取码: 1234"],
    [`${PAN}?pwd=1234, 提取码: 1234`, `${PAN}?pwd=1234`, "提取码: 1234"],
    [`${PAN},提取码1234`, PAN, "提取码1234"],
    [`${PAN}，提取码1234`, PAN, "提取码1234"],
    [`${PAN}。提取码：1234`, PAN, "提取码：1234"],
    [`${PAN}提取码1234`, PAN, "提取码1234"],
    [`${PAN}提取码: 1234`, PAN, "提取码: 1234"],
    [`${PAN}提取码为：1234`, PAN, "提取码为：1234"],
    [`${PAN}提取码1234.`, PAN, "提取码1234."],
    [`${PAN}——提取码1234`, PAN, "提取码1234"],
    [`${PAN}(提取码:1234)`, PAN, "(提取码:1234)"],
    [`${PAN}（提取码：1234）`, PAN, "（提取码：1234）"],
    [`${PAN}提取码1234，文件是第三章.pdf`, PAN, "提取码1234，文件是第三章.pdf"],
    [`提取码：1234 链接：${PAN}`, PAN, "提取码：1234"],
    [`通过网盘分享的文件：课件.pdf 链接: ${PAN} 提取码: 1234`, PAN, "通过网盘分享的文件：课件.pdf 提取码: 1234"],
    ["https://meeting.tencent.com/dm/abc会议密码123456", "https://meeting.tencent.com/dm/abc", "会议密码123456"],
    // 漏写了 https://
    ["pan.baidu.com/s/1abc，提取码1234", PAN, "提取码1234"],
    ["pan.baidu.com/s/1abc提取码1234", PAN, "提取码1234"],
    ["pan.baidu.com/s/1abc 提取码 1234", PAN, "提取码 1234"],
    ["链接:pan.baidu.com/s/1abc 提取码:1234", PAN, "提取码:1234"],
    ["www.a.com/x（密码1234）", "https://www.a.com/x", "（密码1234）"],
    ["www.a.com/a.pdf。", "https://www.a.com/a.pdf", null],
    ["example.com", "https://example.com", null],
    // 网址后面不空格直接写别的话
    [`${PAN}，第三章.pdf`, PAN, "第三章.pdf"],
    ["课件在https://a.com/x里，自己看", "https://a.com/x", "课件在 里，自己看"],
    ["https://a.com/第三章.pdf，再看第四章.pdf", "https://a.com/第三章.pdf", "再看第四章.pdf"],
    ["https://a.com/1，https://a.com/2", "https://a.com/1", "https://a.com/2"],
    ["链接失效请找我 https://a.com/a.pdf", "https://a.com/a.pdf", "链接失效请找我"],
    // 包着网址的括号、句尾的标点、「链接」标签都不留
    ["(https://a.com/a.pdf)", "https://a.com/a.pdf", null],
    ["（https://a.com/a.pdf）", "https://a.com/a.pdf", null],
    ["[课件](https://a.com/a.pdf)", "https://a.com/a.pdf", "[课件]"],
    ["https://a.com/a.pdf.", "https://a.com/a.pdf", null],
    ["https://a.com/a.pdf。", "https://a.com/a.pdf", null],
    ["链接地址：https://a.com/a.pdf", "https://a.com/a.pdf", null],
    ["下载链接（https://a.com/a.pdf）", "https://a.com/a.pdf", null],
  ])("%s", (url, address, rest) => {
    expect(open(url)).toMatchObject({ href: new URL(address).href, body: rest, meta: "链接" });
  });

  it.each([
    "https://a.com/第三章（利率）.pdf",
    "https://a.com/第三章(上).pdf",
    "https://a.com/《货币银行学》.pdf",
    "https://a.com/课件，第三章.pdf",
    "https://a.com/密码1.pdf",
    "https://a.com/密码2024.pdf",
    "https://a.com/第3章",
    "https://a.com/f?name=第3章&v=2",
    "https://a.com/wiki/Moody's_Ratings",
    "https://en.wikipedia.org/wiki/Bond_(finance)",
    "https://view.officeapps.live.com/op/view.aspx?src=https://a.com/第三章.pptx",
  ])("%s 整个都是网址", (url) => {
    expect(open(url)).toMatchObject({ href: new URL(url).href, body: null });
  });

  it.each([
    "teacher@example.com",
    "1.5/2.0",
    "https://",
    "javascript:alert(1)//a.com/x",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.com/a.pdf",
    "mailto:teacher@example.com",
  ])("%s 不是网址，字照样给学生看", (url) => {
    expect(open(url)).toMatchObject({ href: undefined, body: url, meta: null });
  });

  it("只有讲义和资源给学生链接，其他类型里可能是老师自己的备注", () => {
    const url = "https://a.com/答案.pdf 提取码 1234";
    for (const blockType of ["simulation_config", "quiz", "subjective", "custom"]) {
      expect(transformSectionBlocks([makeBlock({ blockType, data: { url } })])[0]).toMatchObject({ href: undefined, body: null, meta: null });
    }
  });
});

describe("讲义里的链接", () => {
  // 有 href 的一行，正文直接展开
  const render = (body: string) => renderToStaticMarkup(createElement(ContentBlockRow, { kind: "markdown", title: "讲义", href: "https://row.example.com/", body }));
  const links = (body: string) =>
    [...render(body).matchAll(/<a href="([^"]*)" target="_blank" rel="noopener noreferrer"[^>]*>([^<]*)<\/a>/g)].map((m) => [decodeURI(m[1]), m[2]]);

  it("直接写的网址能点，提取码留在旁边", () => {
    expect(links("课件：https://pan.baidu.com/s/1abc，提取码1234")).toEqual([["https://pan.baidu.com/s/1abc", "https://pan.baidu.com/s/1abc"]]);
    expect(render("课件：https://pan.baidu.com/s/1abc，提取码1234")).toContain("</a>，提取码1234</p>");
    expect(links("先看 https://a.com/1，再看 www.a.com/2。")).toEqual([["https://a.com/1", "https://a.com/1"], ["https://www.a.com/2", "www.a.com/2"]]);
  });

  it("[文字](网址) 能点，加粗里的、网址带括号的也行", () => {
    expect(links("**[课件](https://a.com/a.pdf)**")).toEqual([["https://a.com/a.pdf", "课件"]]);
    expect(render("**[课件](https://a.com/a.pdf)**")).toMatch(/<strong><a [^>]*>课件<\/a><\/strong>/);
    expect(links("[课件](https://a.com/第三章(上).pdf)看完")).toEqual([["https://a.com/第三章(上).pdf", "课件"]]);
  });

  it("不是 http / https 的不给点，标签原样显示成字", () => {
    expect(links("[点我](javascript:alert(1)) ftp://a.com/x teacher@example.com")).toEqual([]);
    expect(render("<img src=x onerror=alert(1)>")).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

it("老师贴了很长的内容，页面也不会卡住", () => {
  const long = [
    "https://a.com/x提取码" + " ".repeat(50_000) + "1",
    "- " + " ".repeat(50_000) + "1",
    "[a](https://x".repeat(50_000),
    "[".repeat(50_000),
    "**".repeat(50_000),
    "https://a.com/" + ".".repeat(50_000) + "x",
    "a.".repeat(50_000),
  ];
  const started = performance.now();
  for (const text of long) {
    const [block] = transformSectionBlocks([makeBlock({ blockType: "resource", data: { url: text, description: text } })]);
    renderToStaticMarkup(createElement(ContentBlockRow, { ...block, href: "https://a.com/" }));
  }
  // 平时两秒左右；以前的写法光是其中一段就要二十几秒
  expect(performance.now() - started).toBeLessThan(8_000);
}, 60_000);

describe("transformSectionTasks", () => {
  const now = new Date("2026-04-23T10:00:00");
  const mkT = (id: string, status: string, due: string) => ({
    id,
    taskName: `任务 ${id}`,
    taskType: "quiz",
    status,
    dueAt: due,
    slot: "post",
  });

  it("filters out non-published tasks", () => {
    const tasks = [
      mkT("a", "draft", "2026-05-01T00:00:00"),
      mkT("b", "published", "2026-05-01T00:00:00"),
    ];
    const r = transformSectionTasks(tasks, new Map(), now);
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe("b");
  });

  it("uses student state for status + score label", () => {
    const tasks = [mkT("a", "published", "2026-04-20T00:00:00")];
    const state: DashboardTaskState = {
      id: "a",
      studentStatus: "graded",
      canSubmit: false,
      latestScore: 85,
      latestMaxScore: 100,
    };
    const r = transformSectionTasks(tasks, new Map([["a", state]]), now);
    expect(r[0].status).toBe("graded");
    expect(r[0].scoreLabel).toBe("85/100");
    expect(r[0].dueLabel).toBeNull();
  });

  it("shows dueLabel only for todo tasks", () => {
    const tasks = [mkT("a", "published", "2026-04-24T09:00:00")];
    const state: DashboardTaskState = {
      id: "a",
      studentStatus: "todo",
      canSubmit: true,
    };
    const r = transformSectionTasks(tasks, new Map([["a", state]]), now);
    expect(r[0].status).toBe("todo");
    expect(r[0].dueLabel).toBe("明天 09:00");
  });
});

describe("computeSectionState + statusLine", () => {
  const now = new Date("2026-04-23T10:00:00");

  it("'done' when all published tasks are submitted or graded", () => {
    const sec = makeSection({
      taskInstances: [
        {
          id: "t1",
          taskType: "quiz",
          status: "published",
          dueAt: "2026-04-20T10:00:00",
          slot: "post",
        },
      ],
    });
    const state = new Map<string, DashboardTaskState>([
      [
        "t1",
        { id: "t1", studentStatus: "graded", canSubmit: false, latestScore: 9, latestMaxScore: 10 },
      ],
    ]);
    const agg = computeSectionState(4, sec, state, null, now);
    expect(agg.state).toBe("done");
    expect(agg.number).toBe("5.1");
    expect(computeSectionStatusLine(agg)).toBe("已完成 · 得分 9/10");
  });

  it("'active' when some but not all tasks are completed", () => {
    const sec = makeSection({
      taskInstances: [
        {
          id: "t1",
          taskType: "quiz",
          status: "published",
          dueAt: "2026-05-01T10:00:00",
          slot: "post",
        },
        {
          id: "t2",
          taskType: "subjective",
          status: "published",
          dueAt: "2026-05-01T10:00:00",
          slot: "post",
        },
      ],
    });
    const state = new Map<string, DashboardTaskState>([
      ["t1", { id: "t1", studentStatus: "submitted", canSubmit: false }],
      ["t2", { id: "t2", studentStatus: "todo", canSubmit: true }],
    ]);
    const agg = computeSectionState(4, sec, state, null, now);
    expect(agg.state).toBe("active");
    expect(computeSectionStatusLine(agg)).toBe("本节进行中 · 1 项未完成");
  });

  it("'upcoming' when no task progress yet", () => {
    const sec = makeSection({
      taskInstances: [
        {
          id: "t1",
          taskType: "quiz",
          status: "published",
          dueAt: "2026-05-01T10:00:00",
          slot: "post",
        },
      ],
    });
    const agg = computeSectionState(4, sec, new Map(), null, now);
    expect(agg.state).toBe("upcoming");
  });

  it("'locked' when section has no tasks and semester not started yet", () => {
    const sec = makeSection({ taskInstances: [] });
    const agg = computeSectionState(4, sec, new Map(), new Date("2026-05-01"), now);
    expect(agg.state).toBe("locked");
    expect(computeSectionStatusLine(agg)).toBe("暂未解锁");
  });

  it("开学前就放了能打开的讲义或链接，不写「未解锁」；只有老师备注的还是未解锁", () => {
    const state = (block: Partial<RawContentBlock>) =>
      computeSectionState(4, makeSection({ contentBlocks: [makeBlock(block)] }), new Map(), new Date("2026-05-01"), now);
    const lecture = state({ blockType: "markdown", data: { content: "第一章" } });
    expect(lecture.state).toBe("upcoming");
    expect(computeSectionStatusLine(lecture)).toBe("暂无任务");
    expect(state({ blockType: "resource", data: { url: "https://a.com/a.pdf" } }).state).toBe("upcoming");
    expect(state({ blockType: "custom", data: { url: "https://a.com/a.pdf" } }).state).toBe("locked");
  });
});

describe("computeChapterStatus", () => {
  it("returns 'done' only when all sections are done", () => {
    expect(
      computeChapterStatus([
        {
          id: "1", number: "1.1", title: "a", state: "done",
          taskCount: 1, completedTaskCount: 1, hasGraded: true,
          firstGradedScore: { score: 10, maxScore: 10 },
        },
        {
          id: "2", number: "1.2", title: "b", state: "done",
          taskCount: 1, completedTaskCount: 1, hasGraded: false,
          firstGradedScore: null,
        },
      ]),
    ).toBe("done");
  });

  it("returns 'active' when some section is active or done but not all", () => {
    expect(
      computeChapterStatus([
        {
          id: "1", number: "1.1", title: "a", state: "active",
          taskCount: 2, completedTaskCount: 1, hasGraded: false,
          firstGradedScore: null,
        },
        {
          id: "2", number: "1.2", title: "b", state: "upcoming",
          taskCount: 1, completedTaskCount: 0, hasGraded: false,
          firstGradedScore: null,
        },
      ]),
    ).toBe("active");
  });

  it("returns 'upcoming' when no sections started", () => {
    expect(
      computeChapterStatus([
        {
          id: "1", number: "1.1", title: "a", state: "upcoming",
          taskCount: 1, completedTaskCount: 0, hasGraded: false,
          firstGradedScore: null,
        },
      ]),
    ).toBe("upcoming");
  });

  // 审计 4-5：没有任务的小节（只放讲义）永远不会“完成”，以前会让整章永远完成不了，课程页写「0 / 3 章」
  it("ignores sections without tasks: all task sections done → chapter done", () => {
    expect(
      computeChapterStatus([
        {
          id: "1", number: "1.1", title: "讲义", state: "upcoming",
          taskCount: 0, completedTaskCount: 0, hasGraded: false,
          firstGradedScore: null,
        },
        {
          id: "2", number: "1.2", title: "b", state: "done",
          taskCount: 1, completedTaskCount: 1, hasGraded: false,
          firstGradedScore: null,
        },
      ]),
    ).toBe("done");
  });

  it("a chapter with no tasks at all is not done", () => {
    expect(
      computeChapterStatus([
        {
          id: "1", number: "1.1", title: "讲义", state: "upcoming",
          taskCount: 0, completedTaskCount: 0, hasGraded: false,
          firstGradedScore: null,
        },
      ]),
    ).toBe("upcoming");
  });

  it("returns 'upcoming' for empty chapter", () => {
    expect(computeChapterStatus([])).toBe("upcoming");
  });
});
