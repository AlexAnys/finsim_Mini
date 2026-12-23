import { describe, it, expect } from "vitest";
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
