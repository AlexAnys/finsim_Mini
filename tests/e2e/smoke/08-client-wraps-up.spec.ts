import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { apiLoginAs, cleanupPublishedTaskAndInstance, getOwnClassId } from "./_setup";
import { clientQuestions, MAX_CLIENT_QUESTIONS } from "../../../lib/simulation/client-questions";

/** 用真 AI 走一遍：学生把要点都讲到了，客户会自己收尾，主动问的不超过 5 句。只在客户的提示词或模型变了时才跑，不然不调 AI。 */
const WATCHED = ["lib/ai/prompts/simulation-chat.ts", ":(glob)lib/ai/text-model*", ":(glob)lib/simulation/client-*"];
const changed = () => execFileSync("git", ["diff", "--name-only", "origin/main...HEAD", "--", ...WATCHED], { encoding: "utf8" }).trim();

const SCENARIO = "小林，22 岁，刚工作一年，想买一辆车。每月到手 8000 元，房租 2000，吃饭交通 1800，奶茶、聚餐、游戏这些 3000 左右，存款 5000。";
const OPENING = "你好，我想买辆车，可是每个月都存不下什么钱，想请你帮我看看。";
const CASES = [
  { name: "给建议的任务，学生讲完要点", requirements: "问清收支\n分清必要和可选的消费\n算出每月要存多少\n提醒养车还要花钱", criteria: ["需求分析", "方案建议"], says: [
    "您好，我先了解一下：您每个月收入多少、大概花多少，现在有多少存款？",
    "好的。房租吃饭这些是必要的，奶茶、聚餐、游戏是可选的，先从可选的里省，每月省五百到八百。",
    "目标可以定六万左右的车，先攒两万首付，每月存一千五，一年多就够。",
    "买车以后每个月还有保险、油费、停车和保养，大概一千块，要提前算进去。",
    "我的建议就是这些：先省可选的消费，每月存一千五，攒够首付再买，养车的钱也留出来。",
    "对，就按这个来就可以。",
    "没有别的了，您照着做就行。",
  ] },
  { name: "只要了解情况的任务，学生不给建议", requirements: "问清每月收入和支出\n问清打算什么时候买车、预算多少", criteria: ["问清收支", "问清目标"], says: [
    "您好，今天我先了解情况。您每个月收入多少、大概花在哪些地方？",
    "明白了。那您打算什么时候买车，预算大概多少？",
    "好的，收支和买车的打算我都记下了，今天先了解到这里，方案下次再给您。",
    "是的，今天就到这里。",
    "好，下次见。",
  ] },
];

for (const { name, requirements, criteria, says } of CASES) {
  test(`smoke-08 ${name}，AI 客户自己收尾`, async ({ baseURL }) => {
    if (!changed()) {
      console.log("客户的提示词和模型都没变，不调 AI");
      return;
    }
    const student = await apiLoginAs(baseURL!, "student1");
    const teacher = await apiLoginAs(baseURL!, "teacher1");
    const classId = await getOwnClassId(student);
    const courses = (await (await teacher.get("/api/lms/courses?take=50")).json()).data;
    const course = (courses.items ?? courses).find((c: { classId: string | null }) => c.classId === classId);
    const created = await teacher.post("/api/tasks", { data: {
      taskType: "simulation", taskName: `smoke-08-${Date.now()}`,
      simulationConfig: { scenario: SCENARIO, openingLine: OPENING, dialogueRequirements: requirements },
      scoringCriteria: criteria.map((criterion, order) => ({ name: criterion, maxPoints: 50, order })),
    } });
    expect(created.status()).toBe(201);
    const taskId = (await created.json()).data.id;
    const instance = await teacher.post("/api/lms/task-instances", { data: {
      title: "smoke-08", taskId, taskType: "simulation", classId, courseId: course.id, dueAt: new Date(Date.now() + 86400_000).toISOString(),
    } });
    const taskInstanceId = (await instance.json()).data.id;
    try {
      expect((await teacher.post(`/api/lms/task-instances/${taskInstanceId}/publish`)).status()).toBe(200);
      const transcript: Array<{ role: string; text: string; end?: boolean }> = [{ role: "ai", text: OPENING }];
      console.log(`${name}\n客户：${OPENING}`); // 过没过都留下对话，方便人看
      for (const text of says) {
        transcript.push({ role: "student", text });
        const res = await student.post("/api/ai/chat", { data: { taskId, taskInstanceId, scenario: "s", transcript } });
        expect(res.status()).toBe(200);
        const { reply, end } = (await res.json()).data;
        transcript.push({ role: "ai", text: reply, end });
        console.log(`学生：${text}\n客户${end ? "（收）" : ""}：${reply}`);
        if (end) break;
      }
      const talk = transcript.map((m) => `${m.role}: ${m.text}`).join("\n");
      expect(transcript.at(-1)!.end, talk).toBe(true);
      expect(transcript.filter((m) => m.role === "student").length, `第一句只问了收支就收了：\n${talk}`).toBeGreaterThan(1);
      expect(clientQuestions(transcript).length, talk).toBeLessThanOrEqual(MAX_CLIENT_QUESTIONS);
    } finally {
      await cleanupPublishedTaskAndInstance(teacher, taskId, taskInstanceId);
      await student.dispose();
      await teacher.dispose();
    }
  });
}
