import type { Page } from "@playwright/test";
import { test, expect, createPublished, gradeRow, mockControl } from "./fixtures";

// SIM-C 交卷预览：点「交卷」先到预览页（不提交、不计次），返回修改不丢内容；
// 只有「确认交卷」发起一次正式提交，连点也只算一次；提交失败留在预览页、草稿不丢。重来收进「更多」并单独确认。
const simulation = {
  taskType: "simulation",
  simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，希望先了解风险。" },
  scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
};
const composerOf = (page: Page) => page.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");

/** 发一句并等客户回完（回复在路上时输入框不能用） */
async function say(page: Page, text: string) {
  await composerOf(page).fill(text);
  await page.getByRole("button", { name: /^发送/ }).click();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(composerOf(page)).toBeEnabled({ timeout: 30_000 });
}

/** 确认交卷：服务器照常收下并落库，但回执在路上丢了 */
async function confirmButLoseReceipt(page: Page) {
  let posts = 0;
  await page.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await page.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "交卷没有成功" })).toContainText("网络中断，没收到服务器回执");
  await page.unroute("**/api/submissions");
  expect(posts).toBe(1);
}

/**
 * 回到旧版页面留下的样子：只剩提交编号（旧版页面把它放在同一账号共用的编号键里），没有这一版的记录。
 * 返回这个编号。
 */
async function dropVersionRecord(page: Page, instanceId: string) {
  return page.evaluate((id) => {
    let requestId: string | null = null;
    let legacyKey: string | null = null;
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith("finsim_sim_sent_") || !k.includes(id)) continue;
      try {
        requestId = (JSON.parse(localStorage.getItem(k) ?? "{}") as { requestId?: string }).requestId ?? requestId;
      } catch {
        // 记录读不出来就当没有
      }
      legacyKey = k.replace("finsim_sim_sent_", "finsim_submission_request_").split(":")[0];
      localStorage.removeItem(k);
    }
    const existing = Object.keys(localStorage).find((k) => k.startsWith("finsim_submission_request_") && k.includes(id));
    if (existing) return localStorage.getItem(existing);
    if (legacyKey && requestId) localStorage.setItem(legacyKey, requestId);
    return requestId;
  }, instanceId);
}

const requestKeyLeft = (page: Page, instanceId: string) =>
  page.evaluate((id) => Object.keys(localStorage).some((k) => k.startsWith("finsim_submission_request_") && k.includes(id)), instanceId);

const draftText = (page: Page, instanceId: string) =>
  page.evaluate((id) => Object.entries(localStorage).find(([k]) => k.startsWith("finsim_sim_draft_") && k.includes(id))?.[1] ?? "", instanceId);

const localKeys = (page: Page, instanceId: string) =>
  page.evaluate(
    (id) => Object.keys(localStorage).filter((k) => k.includes(id) && (k.startsWith("finsim_sim_draft_") || k.startsWith("finsim_sim_sent_"))),
    instanceId,
  );

test("hand-in goes through a separate review page; going back keeps the draft, a failed hand-in keeps it too, and a double click submits once", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  await composer.fill("我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
  await composer.fill("这句还没发出去");

  // 重来在「更多」里，单独确认；取消后对话原样
  await student.getByRole("button", { name: "更多操作" }).click();
  await student.getByRole("menuitem", { name: /重来/ }).click();
  await expect(student.getByRole("alertdialog")).toContainText("重新开始这次对话？");
  await student.getByRole("button", { name: "取消", exact: true }).click();
  await expect(student.getByText("我建议先留出六个月应急资金。", { exact: true })).toBeVisible();

  // 交卷 → 预览页：实际轮次、消息数、最近回答、客户最后一问、提交次数；这一步没有提交
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student).toHaveURL(/[?&]step=review/);
  await expect(student.getByTestId("review-turns")).toContainText("1");
  await expect(student.getByTestId("review-messages")).toContainText("3");
  await expect(student.getByTestId("review-recent-answers")).toContainText("我建议先留出六个月应急资金。");
  await expect(student.getByTestId("review-last-client")).toContainText("我希望先保留应急资金");
  await expect(student.getByTestId("review-unanswered")).toBeVisible();
  await expect(student.getByTestId("review-attempts")).toContainText("还没交过，不限次数");
  await expect(student.getByTestId("review-release-note")).toContainText("成绩在教师公布后可见");
  await student.getByRole("button", { name: /全部对话/ }).click();
  await expect(student.getByRole("list", { name: "完整对话" })).toContainText("我有一笔存款，希望先了解风险。");
  expect(await db.submission.count({ where: mine })).toBe(0);

  // 返回修改：回到对话页，输入框里没发的字还在，没有提交
  await student.getByRole("button", { name: "返回修改" }).last().click();
  await expect(student).not.toHaveURL(/step=review/);
  await expect(composer).toHaveValue("这句还没发出去");
  expect(await db.submission.count({ where: mine })).toBe(0);

  // 去回复：回到对话页并把光标放进输入框
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await student.getByRole("button", { name: "去回复" }).click();
  await expect(composer).toBeFocused();

  // 提交失败：留在预览页说明原因，草稿和对话都在，没有提交
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  let posts = 0;
  await student.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "UNAVAILABLE", message: "服务暂时不可用" } }) });
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(student.getByRole("alert").filter({ hasText: "交卷没有成功" })).toContainText("交卷没有成功：服务暂时不可用");
  await expect(student.getByTestId("review-recent-answers")).toContainText("我建议先留出六个月应急资金。");
  expect(posts).toBe(1);
  expect(await db.submission.count({ where: mine })).toBe(0);
  const draftKeys = await student.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("finsim_sim_draft_")));
  expect(draftKeys.length).toBeGreaterThan(0);
  await student.unroute("**/api/submissions");

  // 连点确认：只发一次正式提交，只有一份答卷
  let confirmPosts = 0;
  student.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/submissions") confirmPosts++;
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).dblclick();
  // 交卷成功：离开预览页，地址去掉预览标记（刷新或后退不会回到一份已经交掉的预览）
  await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toHaveCount(0);
  await expect(student).not.toHaveURL(/step=review/);
  const row = await gradeRow(pilot, instance.id);
  expect(Number(row.score)).toBe(80);
  expect(confirmPosts).toBe(1);
  expect(await db.submission.count({ where: mine })).toBe(1);
  const saved = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
  expect(JSON.stringify(saved.transcript)).toContain("六个月应急资金");
  expect(JSON.stringify(saved.transcript)).not.toContain("这句还没发出去");
});

test("a hand-in the server accepted but whose receipt was lost is recovered on the last attempt, by re-opening the review or by reloading it, without counting again", async ({ pilot }) => {
  const { student, db } = pilot;
  for (const way of ["reopen", "reload"] as const) {
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 1 } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    await expect(student.getByTestId("review-attempts")).toContainText("确认后算第 1 次提交，最多 1 次");
    await confirmButLoseReceipt(student);
    expect(await db.submission.count({ where: mine })).toBe(1);

    if (way === "reopen") {
      await student.getByRole("button", { name: "返回修改" }).last().click();
      await expect(student).not.toHaveURL(/step=review/);
      await student.getByRole("button", { name: "交卷", exact: true }).click();
    } else {
      await student.reload();
    }
    // 认出这一版已经交上去：取回原回执到已提交页，不卡在「次数已用完」，也不多交一份
    await expect(student.getByRole("button", { name: "查看成绩" })).toBeVisible();
    await expect(student.getByText(/提交机会已用完/)).toHaveCount(0);
    await expect(student).not.toHaveURL(/step=review/);
    expect(await db.submission.count({ where: mine })).toBe(1);
    const row = await db.submission.findFirstOrThrow({ where: mine });
    expect(await db.asyncJob.count({ where: { type: "submission_grade", entityId: row.id } })).toBe(1);
    expect(await localKeys(student, instance.id)).toEqual([]);
  }
});

test("after a lost receipt, later edits are kept and not passed off as handed in; the student is told which version counted, and handing in the edited one is a separate, explicit attempt", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 1 } });
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-messages")).toContainText("3");
  await confirmButLoseReceipt(student);

  // 回去补一轮（5 条）再进预览：说明 3 条那版已交、算 1 次；次数用完，不能交，也不显示成已交
  await student.getByRole("button", { name: "返回修改" }).last().click();
  await say(student, "补充一句：期限越长，可以多配一些权益类资产。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  const notice = student.getByTestId("review-accepted-earlier");
  await expect(notice).toContainText("（3 条消息）已经交上去了，算 1 次");
  await expect(notice).toContainText("提交次数已用完，老师收到的是那一版");
  await expect(student.getByTestId("review-messages")).toContainText("5");
  await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toBeDisabled();
  await expect(student.getByTestId("review-exhausted")).toContainText("草稿仍保留在本机");
  expect(await db.submission.count({ where: mine })).toBe(1);
  const first = await db.submission.findFirstOrThrow({ where: mine, include: { simulationSubmission: true } });
  const firstTranscript = first.simulationSubmission!.transcript as Array<{ text: string }>;
  expect(firstTranscript).toHaveLength(3);
  expect(JSON.stringify(firstTranscript)).not.toContain("期限越长");
  const draft = await student.evaluate((id) => Object.entries(localStorage).find(([k]) => k.startsWith("finsim_sim_draft_") && k.includes(id))?.[1] ?? "", instance.id);
  expect(draft).toContain("期限越长");

  // 老师多给一次机会：刷新后按正常次数规则，学生自己确认才把改过的这版交上去，算第 2 次
  await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 2 } });
  await student.reload();
  await expect(student.getByTestId("review-attempts")).toContainText("确认后算第 2 次提交，最多 2 次");
  await expect(student.getByTestId("review-messages")).toContainText("5");
  expect(await db.submission.count({ where: mine })).toBe(1);
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(student.getByRole("button", { name: "返回任务" })).toBeVisible();
  expect(await db.submission.count({ where: mine })).toBe(2);
  const latest = await db.submission.findFirstOrThrow({ where: mine, orderBy: { submittedAt: "desc" }, include: { simulationSubmission: true } });
  const latestTranscript = latest.simulationSubmission!.transcript as Array<{ text: string }>;
  expect(latestTranscript).toHaveLength(5);
  expect(JSON.stringify(latestTranscript)).toContain("期限越长");
});

test("while a reply is still on its way the review page can be reached with browser forward but cannot hand in; what it shows is what gets saved, and the draft does not come back afterwards", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student).toHaveURL(/step=review/);
  await student.goBack({ waitUntil: "commit" });
  await expect(student).not.toHaveURL(/step=review/);

  // 再发一句，客户的回复先卡在路上
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await student.route("**/api/ai/chat", async (route) => {
    await gate;
    await route.continue();
  });
  await composerOf(student).fill("期限越长，可以多配一些权益类资产。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(composerOf(student)).toBeDisabled();
  await student.goForward({ waitUntil: "commit" });
  await expect(student).toHaveURL(/step=review/);
  const confirm = student.getByRole("button", { name: "确认交卷", exact: true });
  await expect(student.getByTestId("review-busy")).toContainText("还在回复，等回复完成再交卷");
  await expect(confirm).toBeDisabled();
  await expect(student.getByTestId("review-messages")).toContainText("4");

  release();
  await expect(student.getByTestId("review-messages")).toContainText("5");
  await expect(student.getByTestId("review-busy")).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await student.unroute("**/api/ai/chat");
  await confirm.click();
  await expect(student.getByRole("button", { name: "返回任务" })).toBeVisible();

  const row = await db.submission.findFirstOrThrow({ where: mine, include: { simulationSubmission: true } });
  const transcript = row.simulationSubmission!.transcript as Array<{ text: string }>;
  expect(transcript).toHaveLength(5);
  expect(transcript.every((m) => m.text.trim().length > 0)).toBe(true);
  expect(JSON.stringify(transcript)).toContain("期限越长");
  await student.waitForTimeout(1000);
  expect(await localKeys(student, instance.id)).toEqual([]);
});

test("after handing in, one click on 返回任务 leaves the simulation, whether it was entered from the task center, reloaded on the review page, or opened directly", async ({ pilot }) => {
  const { student } = pilot;
  for (const way of ["from-tasks", "reload-on-review", "two-rounds-reload-back", "two-rounds-then-reload"] as const) {
    const instance = await createPublished(pilot, simulation);
    await student.goto("/tasks");
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    if (way.startsWith("two-rounds")) {
      // 连续两轮「预览 → 刷新 → 返回修改」：预览页不在历史里越堆越多
      for (let round = 0; round < 2; round++) {
        await student.getByRole("button", { name: "交卷", exact: true }).click();
        await expect(student).toHaveURL(/step=review/);
        await student.reload();
        await expect(student.getByTestId("review-messages")).toContainText("3");
        await student.getByRole("button", { name: "返回修改" }).last().click();
        await expect(student).not.toHaveURL(/step=review/);
        await expect(composerOf(student)).toBeVisible();
      }
    }
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    await expect(student).toHaveURL(/step=review/);
    if (way === "reload-on-review" || way === "two-rounds-then-reload") await student.reload();
    await student.getByRole("button", { name: "确认交卷", exact: true }).click();
    await student.getByRole("button", { name: "返回任务" }).click();
    await expect(student, way).toHaveURL(/\/tasks(\?.*)?$/);
  }

  // 直接打开（没有上一页）：回到任务中心
  const instance = await createPublished(pilot, simulation);
  const direct = await student.context().newPage();
  await direct.goto(`/sim/${instance.id}`);
  await say(direct, "我建议先留出六个月应急资金。");
  await direct.getByRole("button", { name: "交卷", exact: true }).click();
  await direct.getByRole("button", { name: "确认交卷", exact: true }).click();
  await direct.getByRole("button", { name: "返回任务" }).click();
  await expect(direct).toHaveURL(/\/tasks(\?.*)?$/);
  await direct.close();
});

test("while the hand-in is on its way every edit entry is locked, browser back included; the late receipt clears only the version the server kept", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-messages")).toContainText("3");

  // 服务器照常收下（3 条），回执晚到
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let saved!: () => void;
  const savedOnServer = new Promise<void>((resolve) => (saved = resolve));
  await student.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    saved();
    await gate;
    await route.fulfill({ response });
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await savedOnServer;
  expect(await db.submission.count({ where: mine })).toBe(1);

  // 预览页上：去回复、返回修改（顶栏和底栏）、重来都点不了
  await expect(student.getByTestId("review-unanswered")).toBeDisabled();
  for (const back of await student.getByRole("button", { name: "返回修改" }).all()) await expect(back).toBeDisabled();
  await student.getByRole("button", { name: "更多操作" }).click();
  await expect(student.getByRole("menuitem", { name: /重来/ })).toHaveAttribute("data-disabled", "");
  await student.keyboard.press("Escape");

  // 浏览器后退回对话页：对话、交卷、重来都锁着，并说明原因
  await student.goBack({ waitUntil: "commit" });
  await expect(student).not.toHaveURL(/step=review/);
  await expect(student.getByTestId("sim-submit-lock")).toContainText("正在交卷，收到回执前对话、配置和卡片都不能改");
  await expect(composerOf(student)).toBeDisabled();
  await expect(student.getByRole("button", { name: "交卷", exact: true })).toBeDisabled();
  await student.getByRole("button", { name: "更多操作" }).click();
  await expect(student.getByRole("menuitem", { name: /重来/ })).toHaveAttribute("data-disabled", "");
  await student.keyboard.press("Escape");

  release();
  await expect(student.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
  await student.unroute("**/api/submissions");
  expect(await db.submission.count({ where: mine })).toBe(1);
  const row = await db.submission.findFirstOrThrow({ where: mine, include: { simulationSubmission: true } });
  expect(row.simulationSubmission!.transcript as unknown[]).toHaveLength(3);
  await student.waitForTimeout(500);
  expect(await localKeys(student, instance.id)).toEqual([]);
});

test("a pending hand-in left by the previous page version (only a request id) is recovered if unchanged, and kept apart from later edits; nothing is counted automatically", async ({ pilot }) => {
  const { student, db } = pilot;
  for (const way of ["unchanged", "edited"] as const) {
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 2 } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    await confirmButLoseReceipt(student);
    expect(await db.submission.count({ where: mine })).toBe(1);
    expect(await dropVersionRecord(student, instance.id), way).toBeTruthy();

    if (way === "unchanged") {
      // 升级后刷新：服务器上那份就是现在这一版，取回原回执，不多算
      await student.reload();
      await expect(student.getByRole("button", { name: "查看成绩" })).toBeVisible();
      expect(await db.submission.count({ where: mine })).toBe(1);
      expect(await requestKeyLeft(student, instance.id)).toBe(false);
      expect(await localKeys(student, instance.id)).toEqual([]);
      continue;
    }

    // 补答后再进预览：说明 3 条那版已交、算 1 次；补的内容留在草稿里，不自动交
    await student.getByRole("button", { name: "返回修改" }).last().click();
    await say(student, "补充一句：期限越长，可以多配一些权益类资产。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    await expect(student.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
    await expect(student.getByTestId("review-messages")).toContainText("5");
    await expect(student.getByRole("button", { name: "查看成绩" })).toHaveCount(0);
    expect(await db.submission.count({ where: mine })).toBe(1);
    expect(await draftText(student, instance.id)).toContain("期限越长");
    expect(await requestKeyLeft(student, instance.id)).toBe(false);

    // 学生自己确认才交改过的这版，算第 2 次
    await student.getByRole("button", { name: "确认交卷", exact: true }).click();
    await expect(student.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
    expect(await db.submission.count({ where: mine })).toBe(2);
    const latest = await db.submission.findFirstOrThrow({ where: mine, orderBy: { submittedAt: "desc" }, include: { simulationSubmission: true } });
    expect(JSON.stringify(latest.simulationSubmission!.transcript)).toContain("期限越长");
  }
});

test("when the old request id cannot be found yet, handing in reuses it and then checks which version the server kept; if it was the earlier one the edits stay and nothing extra is counted", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 3 } });
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await confirmButLoseReceipt(student);
  const legacyId = await dropVersionRecord(student, instance.id);
  expect(legacyId).toBeTruthy();
  await student.getByRole("button", { name: "返回修改" }).last().click();
  await say(student, "补充一句：期限越长，可以多配一些权益类资产。");

  // 前两次读自己的提交时服务器还没列出旧编号那份（进预览一次、确认前核对一次）
  let hidden = 0;
  const listOwn = (url: URL) => url.pathname === "/api/submissions";
  await student.route(listOwn, async (route) => {
    if (route.request().method() !== "GET" || hidden >= 2) return route.continue();
    hidden++;
    const response = await route.fetch();
    const json = await response.json();
    json.data.items = json.data.items.filter((it: { requestId?: string }) => it.requestId !== legacyId);
    json.data.total = json.data.items.length;
    await route.fulfill({ response, json });
  });
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-messages")).toContainText("5");
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();

  // 服务器按旧编号只认原来那份（3 条）：不冒认成功、不清草稿、不多算
  await expect(student.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
  await expect(student).toHaveURL(/step=review/);
  await expect(student.getByRole("button", { name: "查看成绩" })).toHaveCount(0);
  expect(hidden).toBe(2);
  expect(await db.submission.count({ where: mine })).toBe(1);
  expect(await draftText(student, instance.id)).toContain("期限越长");
  expect(await requestKeyLeft(student, instance.id)).toBe(false);
  await student.unroute(listOwn);

  // 要交现在这版，学生再确认一次，算第 2 次
  await expect(student.getByTestId("review-attempts")).toContainText("确认后算第 2 次提交，最多 3 次");
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(student.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
  expect(await db.submission.count({ where: mine })).toBe(2);
  const latest = await db.submission.findFirstOrThrow({ where: mine, orderBy: { submittedAt: "desc" }, include: { simulationSubmission: true } });
  expect(latest.simulationSubmission!.transcript as unknown[]).toHaveLength(5);
});

test("a reused old request id stays marked for checking until the server's own copy is compared: if the old version landed and the new receipt was lost, a reload keeps the edits and counts nothing extra; an unedited draft is still recovered", async ({ pilot }) => {
  const { student, db } = pilot;
  for (const way of ["edited", "unchanged"] as const) {
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 3 } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    // 旧版页面发出的 3 条那份已经落库，但本机只剩旧编号
    await confirmButLoseReceipt(student);
    const legacyId = await dropVersionRecord(student, instance.id);
    expect(legacyId, way).toBeTruthy();
    if (way === "edited") {
      await student.getByRole("button", { name: "返回修改" }).last().click();
      await say(student, "补充一句：期限越长，可以多配一些权益类资产。");
    }

    // 读自己的提交时服务器还没列出旧编号那份；沿用旧编号再交，服务器只认原来那份，这次的回执又丢了
    const hideCount = way === "edited" ? 2 : 1;
    let hidden = 0;
    let posts = 0;
    const own = (url: URL) => url.pathname === "/api/submissions";
    await student.route(own, async (route) => {
      if (route.request().method() === "POST") {
        posts++;
        await route.fetch();
        return route.abort("connectionreset");
      }
      if (hidden >= hideCount) return route.continue();
      hidden++;
      const response = await route.fetch();
      const json = await response.json();
      json.data.items = json.data.items.filter((it: { requestId?: string }) => it.requestId !== legacyId);
      json.data.total = json.data.items.length;
      await route.fulfill({ response, json });
    });
    if (way === "edited") await student.getByRole("button", { name: "交卷", exact: true }).click();
    await expect(student.getByTestId("review-messages")).toContainText(way === "edited" ? "5" : "3");
    const confirm = student.getByRole("button", { name: "确认交卷", exact: true });
    await confirm.click();
    await expect.poll(() => posts, { message: way }).toBe(1);
    await expect(confirm).toBeEnabled();
    await expect(student.getByRole("alert").filter({ hasText: "交卷没有成功" })).toContainText("网络中断，没收到服务器回执");
    await student.unroute(own);
    expect(hidden, way).toBe(hideCount);
    expect(await db.submission.count({ where: mine })).toBe(1);
    // 「还要核对服务器内容」记在本机，刷新后还在
    const marked = await student.evaluate((id) => Object.entries(localStorage).find(([k]) => k.startsWith("finsim_sim_sent_") && k.includes(id))?.[1] ?? "", instance.id);
    expect(marked, way).toContain('"verifyServerContent":true');

    await student.reload();
    if (way === "edited") {
      // 服务器上这个编号存的是 3 条那份：不误报找回，5 条的草稿留着，不多算
      await expect(student.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
      await expect(student.getByTestId("review-messages")).toContainText("5");
      await expect(student.getByRole("button", { name: "查看成绩" })).toHaveCount(0);
      expect(await db.submission.count({ where: mine })).toBe(1);
      expect(await draftText(student, instance.id)).toContain("期限越长");
      const kept = await db.submission.findFirstOrThrow({ where: mine, include: { simulationSubmission: true } });
      expect(kept.simulationSubmission!.transcript as unknown[]).toHaveLength(3);
      // 学生自己确认才交 5 条这版，算第 2 次
      await student.getByRole("button", { name: "确认交卷", exact: true }).click();
      await expect(student.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
      expect(await db.submission.count({ where: mine })).toBe(2);
    } else {
      // 没改过：服务器存的就是这一版，找回原回执，不多算
      await expect(student.getByRole("button", { name: "查看成绩" })).toBeVisible();
      expect(await db.submission.count({ where: mine })).toBe(1);
      expect(await requestKeyLeft(student, instance.id)).toBe(false);
      expect(await localKeys(student, instance.id)).toEqual([]);
    }
  }
});

test("a receipt that arrives in one tab does not wipe a newer draft another tab saved meanwhile; only the matching version is cleared and nothing extra is counted", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-messages")).toContainText("3");

  // A 标签页交卷：服务器收下 3 条，回执晚到
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let saved!: () => void;
  const savedOnServer = new Promise<void>((resolve) => (saved = resolve));
  await student.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    saved();
    await gate;
    await route.fulfill({ response });
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await savedOnServer;

  // B 标签页（同一账号）在这期间补答，存下 5 条的草稿
  const other = await student.context().newPage();
  await other.goto(`/sim/${instance.id}`);
  await say(other, "补充一句：期限越长，可以多配一些权益类资产。");
  await expect.poll(() => draftText(other, instance.id)).toContain("期限越长");

  // A 收到回执：A 交的那版算数，但 B 存下的新草稿不清
  release();
  await expect(student.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
  await student.unroute("**/api/submissions");
  await student.waitForTimeout(500);
  expect(await draftText(student, instance.id)).toContain("期限越长");
  expect(await db.submission.count({ where: mine })).toBe(1);
  const first = await db.submission.findFirstOrThrow({ where: mine, include: { simulationSubmission: true } });
  expect(first.simulationSubmission!.transcript as unknown[]).toHaveLength(3);

  // B 刷新后草稿还是 5 条；学生自己确认才交这一版，算第 2 次
  await other.reload();
  await expect(other.getByText("补充一句：期限越长，可以多配一些权益类资产。", { exact: true })).toBeVisible();
  await other.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(other.getByTestId("review-messages")).toContainText("5");
  expect(await db.submission.count({ where: mine })).toBe(1);
  await other.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(other.getByRole("button", { name: "返回任务" }).last()).toBeVisible();
  expect(await db.submission.count({ where: mine })).toBe(2);
  await other.waitForTimeout(500);
  expect(await localKeys(other, instance.id)).toEqual([]);
  await other.close();
});

/** 这个标签页自己的待核对记录（同一账号别的标签页的记录不算） */
const sentRecordOf = (page: Page, instanceId: string) =>
  page.evaluate((id) => {
    const tab = sessionStorage.getItem("finsim_sim_tab");
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith("finsim_sim_sent_") && k.includes(id) && (!tab || !k.includes(":") || k.endsWith(`:${tab}`)),
    );
    return key ? (localStorage.getItem(key) ?? "") : "";
  }, instanceId);

/** 这个标签页自己记下的提交编号 */
async function requestIdOf(page: Page, instanceId: string) {
  const raw = await sentRecordOf(page, instanceId);
  return raw ? ((JSON.parse(raw) as { requestId?: string }).requestId ?? null) : null;
}

const own = (url: URL) => url.pathname === "/api/submissions";
const postedId = (route: { request: () => { postDataJSON: () => unknown } }) =>
  (route.request().postDataJSON() as { requestId?: string }).requestId ?? "";

test("two tabs recovering the same pending hand-in: whichever tab finishes first, the other still sends the request id it settled on before waiting, so there is one submission and one grading job, even with a single attempt", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { student, db } = pilot;
  for (const order of [
    { held: "other", limit: 2 },
    { held: "student", limit: 1 },
  ] as const) {
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: order.limit } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    // 旧版页面用 R1 交的这一版已经落库，回执丢了，本机只剩 R1
    await confirmButLoseReceipt(student);
    const r1 = await dropVersionRecord(student, instance.id);
    expect(r1).toBeTruthy();
    expect(await db.submission.count({ where: mine })).toBe(1);

    // 两个标签页都会自动找回；后找回的那个标签页第一次读自己的提交先卡住
    const other = await student.context().newPage();
    const tabs = { student, other };
    const posts = { student: [] as string[], other: [] as string[] };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const waiting = new Promise<void>((resolve) => (held = resolve));
    for (const name of ["student", "other"] as const) {
      let first = true;
      await tabs[name].route(own, async (route) => {
        if (route.request().method() === "POST") {
          posts[name].push(postedId(route));
          return route.continue();
        }
        if (name === order.held && first) {
          first = false;
          held();
          await gate;
        }
        return route.continue();
      });
    }
    const openReview = async (page: Page) => {
      if (page === student) return student.reload();
      await other.goto(`/sim/${instance.id}`);
      await other.getByRole("button", { name: "交卷", exact: true }).click();
    };
    const late = tabs[order.held];
    const early = order.held === "other" ? student : other;

    await openReview(late);
    await waiting;
    // 另一个标签页先找回 R1，并清掉本机的 R1 记录
    await openReview(early);
    await expect(early.getByRole("button", { name: "查看成绩" })).toBeVisible();
    expect(await requestKeyLeft(early, instance.id)).toBe(false);

    // 卡住的标签页这时才拿到列表（R1 在里面）：仍用等之前定下的 R1，只找回原回执，不新建编号、不报次数用完
    release();
    await expect(late.getByRole("button", { name: "查看成绩" })).toBeVisible();
    expect(posts.student, order.held).toEqual([r1]);
    expect(posts.other, order.held).toEqual([r1]);
    expect(await db.submission.count({ where: mine })).toBe(1);
    const ids = (await db.submission.findMany({ where: mine, select: { id: true } })).map((s) => s.id);
    expect(await db.asyncJob.count({ where: { type: "submission_grade", entityId: { in: ids } } })).toBe(1);
    await late.waitForTimeout(500);
    expect(await requestKeyLeft(late, instance.id)).toBe(false);
    expect(await localKeys(late, instance.id)).toEqual([]);
    await student.unroute(own);
    await other.close();
  }
});

test("a tab whose reused old request id turns out to hold the older version never takes over or clears the newer hand-in another open tab made: that tab recovers its lost receipt by retrying or reloading, with no third submission, whichever receipt comes first", async ({ pilot }) => {
  test.setTimeout(8 * 60_000);
  const { student, db } = pilot;
  for (const run of [
    { receipt: "after", recoverBy: "retry" },
    { receipt: "after", recoverBy: "reload" },
    { receipt: "before", recoverBy: "retry" },
    { receipt: "before", recoverBy: "reload" },
  ] as const) {
    const label = `${run.receipt}/${run.recoverBy}`;
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 2 } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    // 旧版页面用 R1 交了 3 条那版、回执丢了，本机只剩 R1；之后补答成 5 条
    await confirmButLoseReceipt(student);
    const r1 = await dropVersionRecord(student, instance.id);
    expect(r1, label).toBeTruthy();
    await student.getByRole("button", { name: "返回修改" }).last().click();
    await say(student, "补充一句：期限越长，可以多配一些权益类资产。");

    // A 标签页（student）：前两次读自己的提交时服务器还没列出 R1，于是沿用 R1 交 5 条这版；服务器按 R1 只认 3 条那份，回执先卡住
    const aPosts: string[] = [];
    let aGets = 0;
    let deliver!: () => void;
    const receiptGate = new Promise<void>((resolve) => (deliver = resolve));
    let posted!: () => void;
    const postedOnServer = new Promise<void>((resolve) => (posted = resolve));
    await student.route(own, async (route) => {
      if (route.request().method() === "POST") {
        aPosts.push(postedId(route));
        const response = await route.fetch();
        if (aPosts.length === 1) {
          posted();
          await receiptGate;
        }
        return route.fulfill({ response }).catch(() => undefined);
      }
      if (++aGets <= 2) {
        const response = await route.fetch();
        const json = await response.json();
        json.data.items = json.data.items.filter((it: { requestId?: string }) => it.requestId !== r1);
        json.data.total = json.data.items.length;
        return route.fulfill({ response, json }).catch(() => undefined);
      }
      return route.continue().catch(() => undefined);
    });
    await student.getByRole("button", { name: "交卷", exact: true }).click();
    await expect(student.getByTestId("review-messages")).toContainText("5");
    await student.getByRole("button", { name: "确认交卷", exact: true }).click();
    await postedOnServer;
    expect(await db.submission.count({ where: mine })).toBe(1);

    if (run.receipt === "before") {
      // A 先收到 R1 的回执：核对出收下的是 3 条那版，不冒认
      deliver();
      await expect(student.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
      await expect(student.getByTestId("review-attempts")).toContainText("确认后算第 2 次提交，最多 2 次");
    }

    // B 标签页（同一账号）：学生确认交 5 条这版（R2，算第 2 次），回执丢了
    const other = await student.context().newPage();
    await other.goto(`/sim/${instance.id}`);
    await expect(other.getByText("补充一句：期限越长，可以多配一些权益类资产。", { exact: true })).toBeVisible();
    await other.getByRole("button", { name: "交卷", exact: true }).click();
    if (run.receipt === "after") await expect(other.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
    await expect(other.getByTestId("review-attempts")).toContainText("确认后算第 2 次提交，最多 2 次");
    await confirmButLoseReceipt(other);
    expect(await db.submission.count({ where: mine })).toBe(2);
    const r2 = await requestIdOf(other, instance.id);
    expect(r2, label).toBeTruthy();
    expect(r2).not.toBe(r1);
    const bPosts: string[] = [];
    await other.route(own, async (route) => {
      if (route.request().method() === "POST") bPosts.push(postedId(route));
      return route.continue();
    });

    // A 之后的自动核对：回执晚到的那次核对完再核对一次；回执早到的那次是学生返回修改后再进预览
    const getsBefore = aGets;
    if (run.receipt === "after") {
      deliver();
      await expect(student.getByTestId("review-accepted-earlier")).toContainText("（3 条消息）已经交上去了，算 1 次");
      await expect.poll(() => aGets, { message: label }).toBeGreaterThanOrEqual(getsBefore + 2);
    } else {
      await student.getByRole("button", { name: "返回修改" }).last().click();
      await student.getByRole("button", { name: "交卷", exact: true }).click();
      await expect.poll(() => aGets, { message: label }).toBeGreaterThanOrEqual(getsBefore + 1);
    }
    await student.waitForTimeout(1500);
    // A 不接手 B 的 R2，也不清 B 的编号和版本记录；这一版在 B 那边，A 这里不能再交
    expect(aPosts, label).toEqual([r1]);
    expect(await requestIdOf(other, instance.id), label).toBe(r2);
    expect(await db.submission.count({ where: mine })).toBe(2);
    await expect(student.getByTestId("review-elsewhere")).toBeVisible();
    await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toBeDisabled();

    // B 找回自己的回执：重试或刷新都沿用 R2，不出第三份
    if (run.recoverBy === "retry") await other.getByRole("button", { name: "确认交卷", exact: true }).click();
    else await other.reload();
    await expect(other.getByRole("button", { name: "查看成绩" })).toBeVisible();
    expect(bPosts, label).toEqual([r2]);
    expect(await db.submission.count({ where: mine })).toBe(2);
    const ids = (await db.submission.findMany({ where: mine, select: { id: true } })).map((s) => s.id);
    expect(await db.asyncJob.count({ where: { type: "submission_grade", entityId: { in: ids } } })).toBe(2);
    await other.waitForTimeout(500);
    expect(await sentRecordOf(other, instance.id)).toBe("");

    // B 交完后 A 点「重新核对」：这一版服务器上已经有了，只能找回那份回执，不多算
    await student.getByTestId("review-elsewhere").getByRole("button", { name: "重新核对" }).click();
    await expect(student.getByTestId("review-attempts")).toContainText("这一版已经交上去了");
    await student.getByRole("button", { name: "找回交卷结果" }).click();
    await expect(student.getByRole("button", { name: "查看成绩" })).toBeVisible();
    expect(await db.submission.count({ where: mine })).toBe(2);
    expect(aPosts, label).toEqual([r1, r2]);
    await student.unroute(own);
    await other.close();
  }
});

test("two tabs confirming the same draft at the same moment: deciding to hand in a new copy goes one tab at a time, so only one request id is created; the other tab sees it is being handed in there, counts nothing extra and can then retrieve that receipt, in either order and with one or two attempts", async ({ pilot }) => {
  test.setTimeout(6 * 60_000);
  const { student, db } = pilot;
  for (const { first, limit } of [
    { first: "student", limit: 2 },
    { first: "other", limit: 2 },
    { first: "student", limit: 1 },
    { first: "other", limit: 1 },
  ] as const) {
    const label = `${first}/${limit}`;
    const instance = await createPublished(pilot, simulation);
    await db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: limit } });
    const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
    await student.goto(`/sim/${instance.id}`);
    await say(student, "我建议先留出六个月应急资金。");
    const other = await student.context().newPage();
    await other.goto(`/sim/${instance.id}`);
    await expect(other.getByText("我建议先留出六个月应急资金。", { exact: true })).toBeVisible();
    const tabs = { student, other };
    for (const page of [student, other]) {
      await page.getByRole("button", { name: "交卷", exact: true }).click();
      await expect(page.getByTestId("review-attempts")).toContainText(`确认后算第 1 次提交，最多 ${limit} 次`);
    }

    // 先点确认的标签页：确认前读到的列表还是空的，这份回应先卡住；它的交卷回执也晚到
    const second = first === "student" ? "other" : "student";
    const posts = { student: [] as string[], other: [] as string[] };
    let holdList = true;
    let releaseList!: () => void;
    const listGate = new Promise<void>((resolve) => (releaseList = resolve));
    let listHeld!: () => void;
    const listWaiting = new Promise<void>((resolve) => (listHeld = resolve));
    let releaseReceipt!: () => void;
    const receiptGate = new Promise<void>((resolve) => (releaseReceipt = resolve));
    for (const name of ["student", "other"] as const) {
      await tabs[name].route(own, async (route) => {
        if (route.request().method() === "POST") {
          posts[name].push(postedId(route));
          const response = await route.fetch();
          if (name === first) await receiptGate;
          return route.fulfill({ response }).catch(() => undefined);
        }
        if (name === first && holdList) {
          holdList = false;
          const response = await route.fetch();
          listHeld();
          await listGate;
          return route.fulfill({ response }).catch(() => undefined);
        }
        return route.continue().catch(() => undefined);
      });
    }
    await tabs[first].getByRole("button", { name: "确认交卷", exact: true }).click();
    await listWaiting;
    // 另一个标签页几乎同时确认同一份草稿
    await tabs[second].getByRole("button", { name: "确认交卷", exact: true }).click();
    await tabs[second].waitForTimeout(1500);
    releaseList();
    await expect.poll(() => posts[first].length, { message: label }).toBe(1);
    const r1 = posts[first][0];

    // 后点的标签页：看到这一版正在另一个页面交，不再新建编号、不发请求
    await tabs[second].waitForTimeout(1500);
    expect(posts[second], label).toEqual([]);
    expect(await db.submission.count({ where: mine })).toBe(1);
    await expect(tabs[second].getByTestId("review-elsewhere")).toBeVisible();
    await expect(tabs[second].getByRole("button", { name: "确认交卷", exact: true })).toBeDisabled();

    // 先点的标签页收到回执；后点的标签页重新核对后只能找回那份回执
    releaseReceipt();
    await expect(tabs[first].getByRole("button", { name: "查看成绩" })).toBeVisible();
    await tabs[second].getByTestId("review-elsewhere").getByRole("button", { name: "重新核对" }).click();
    await tabs[second].getByRole("button", { name: "找回交卷结果" }).click();
    await expect(tabs[second].getByRole("button", { name: "查看成绩" })).toBeVisible();
    expect(posts[second], label).toEqual([r1]);
    expect(await db.submission.count({ where: mine })).toBe(1);
    const ids = (await db.submission.findMany({ where: mine, select: { id: true } })).map((s) => s.id);
    expect(await db.asyncJob.count({ where: { type: "submission_grade", entityId: { in: ids } } })).toBe(1);
    await student.unroute(own);
    await other.close();
  }
});

test("an automatic recovery whose hand-in request is cut off offers 找回交卷结果, and when the server's copy of a reused old request id cannot be read after the hand-in the page does not hang on 正在找回: it says so, keeps the draft and the id, and 重新核对 recovers the receipt without counting again", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  await say(student, "我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  // 旧版页面交的这一版已经落库，本机只剩旧编号
  await confirmButLoseReceipt(student);
  const r1 = await dropVersionRecord(student, instance.id);
  expect(r1).toBeTruthy();

  // 刷新预览页自动找回：这次交卷请求断了，按钮变成「找回交卷结果」，不停在「正在找回」
  let posts = 0;
  let cutPost = true;
  let gets = 0;
  let hideAt = 0;
  let abortAt = 0;
  await student.route(own, async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      if (cutPost) return route.abort("connectionreset");
      return route.continue();
    }
    gets++;
    if (gets === hideAt) {
      const response = await route.fetch();
      const json = await response.json();
      json.data.items = json.data.items.filter((it: { requestId?: string }) => it.requestId !== r1);
      json.data.total = json.data.items.length;
      return route.fulfill({ response, json });
    }
    if (gets === abortAt) return route.abort("connectionreset");
    return route.continue();
  });
  await student.reload();
  await expect.poll(() => posts).toBe(1);
  const retrieve = student.getByRole("button", { name: "找回交卷结果" });
  await expect(retrieve).toBeEnabled();
  await expect(student.getByRole("button", { name: "正在找回…" })).toHaveCount(0);
  expect(await db.submission.count({ where: mine })).toBe(1);

  // 本机又只剩旧编号；再点时服务器还没列出它，沿用它交，收到回执后读服务器上的那份失败
  expect(await dropVersionRecord(student, instance.id)).toBe(r1);
  cutPost = false;
  hideAt = gets + 1;
  abortAt = gets + 2;
  await retrieve.click();
  await expect.poll(() => gets).toBe(abortAt);
  expect(posts).toBe(2);

  // 不停在「正在找回」：说明暂时核对不了，给可用的「重新核对」，确认按钮也能点；草稿、旧编号和待核对记录都留着
  const notice = student.getByTestId("review-accepted-earlier");
  await expect(notice).toContainText("暂时核对不了收下的是不是现在这一版");
  await expect(student.getByRole("button", { name: "正在找回…" })).toHaveCount(0);
  await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toBeEnabled();
  const recheck = notice.getByRole("button", { name: "重新核对" });
  await expect(recheck).toBeEnabled();
  expect(await draftText(student, instance.id)).toContain("六个月应急资金");
  expect(await requestIdOf(student, instance.id)).toBe(r1);
  expect(await sentRecordOf(student, instance.id)).toContain('"verifyServerContent":true');
  expect(await db.submission.count({ where: mine })).toBe(1);

  // 重新核对：服务器上旧编号存的就是这一版，找回原回执，不多算
  await recheck.click();
  await expect(student.getByRole("button", { name: "查看成绩" })).toBeVisible();
  expect(posts).toBe(3);
  expect(await db.submission.count({ where: mine })).toBe(1);
  await student.unroute(own);
  await student.waitForTimeout(500);
  expect(await requestKeyLeft(student, instance.id)).toBe(false);
  expect(await localKeys(student, instance.id)).toEqual([]);
});

test("on a 390×844 phone a 4-turn, 9-message dialogue shows the last question, the allocation values and the adjust entry on one screen; long content scrolls clear of the footer", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, {
    ...simulation,
    allocationSections: [
      {
        label: "资产配置方案",
        order: 0,
        items: ["银行存款/货币基金", "债券/债券基金", "混合基金", "股票/股票基金", "保险产品"].map((label, order) => ({ label, order })),
      },
    ],
  });
  await student.setViewportSize({ width: 390, height: 844 });
  await student.goto(`/sim/${instance.id}`);
  for (const text of [
    "您好，我先了解一下您的收入和每月开支，方便说说吗？",
    "明白了。建议先留出六个月生活费作为应急资金。",
    "应急资金放货币基金，随用随取，收益比活期高一些。",
    "剩下的钱按期限分开：三年内要用的放债券基金。",
  ]) await say(student, text);
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-turns")).toContainText("4");
  await expect(student.getByTestId("review-messages")).toContainText("9");
  await expect(student.getByTestId("review-attempts")).toContainText("还没交过");

  const main = student.getByTestId("review-main");
  const footer = (await student.getByTestId("review-footer").boundingBox())!;
  const onFirstScreen = async (name: string, locator: ReturnType<Page["getByTestId"]>) => {
    const box = (await locator.boundingBox())!;
    expect(box.y, `${name} 在屏幕内`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${name} 没被底栏挡住`).toBeLessThanOrEqual(footer.y + 0.5);
  };
  expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
  await onFirstScreen("客户最后的问题", student.getByTestId("review-last-client"));
  await onFirstScreen("配置数值", student.getByRole("list", { name: "资产配置方案的配置" }));
  await onFirstScreen("调整配置", student.getByRole("button", { name: "调整配置" }));
  await expect(student.getByTestId("review-allocation")).toContainText("合计");
  await expect(student.getByTestId("review-release-note")).toContainText("成绩在教师公布后可见");
  await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toBeEnabled();
  expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // 长内容：展开全部对话后在中间区域滚动，滚到底最后一块完整露出、不被底栏挡住
  await student.getByRole("button", { name: /全部对话/ }).click();
  expect(await main.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect.poll(async () => {
    const box = (await student.getByTestId("review-allocation").boundingBox())!;
    return box.y + box.height <= footer.y + 0.5;
  }).toBe(true);
  await student.getByRole("button", { name: "调整配置" }).click();
  await expect(student).not.toHaveURL(/step=review/);
});

test("客户没同意方案、学生只是口头说改好了：页面提醒先改方案；真的改好再发、客户同意了才说可以交卷", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, {
    ...simulation,
    allocationSections: [{ label: "资产配置", order: 0, items: [{ label: "定期存款", order: 0 }, { label: "股票基金", order: 1 }] }],
  });
  const fill = async (deposit: string, stock: string) => {
    await student.getByLabel("定期存款 配比").fill(deposit);
    await student.getByLabel("股票基金 配比").fill(stock);
  };
  const client = (reply: string, extra: object) => ({ reply, mood_score: 0.3, mood_label: "犹豫", student_perf: 0.8, deviated_dimensions: [], ...extra });
  const sent = "理财经理刚把一版资产配置发给你看";
  const agreed = client("这版我放心，就按这个来，谢谢你。", { card_verdict: "confirmed", end: true });
  const canHandIn = student.getByText("客户没有别的问题了，没有要补充的就可以交卷");
  const fixFirst = student.getByText("客户没有别的问题了。说好要改的，先在方案里改好再交卷");
  await student.goto(`/sim/${instance.id}`);

  await fill("40", "60");
  await mockControl({ fixtures: [
    { contains: sent, response: client("股票基金占了六成，我睡不着。", { card_verdict: "objection", end: false }) },
    { contains: "发错了，我重发", response: client("那就按说好的来，谢谢你。", { end: true }) },
  ] });
  await student.getByRole("button", { name: /^提交给客户/ }).click();
  await expect(student.getByText("股票基金占了六成，我睡不着。").first()).toBeVisible();
  await say(student, "发错了，我重发");
  await expect(fixFirst).toBeVisible();
  await expect(canHandIn).toHaveCount(0);

  await fill("90", "10");
  await mockControl({ fixtures: [{ contains: sent, response: agreed }] });
  await student.getByRole("button", { name: /^提交给客户/ }).click();
  await expect(canHandIn).toBeVisible();
  await expect(fixFirst).toHaveCount(0);
});
