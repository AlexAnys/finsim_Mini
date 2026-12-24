import { test, expect, api } from "./fixtures";

// 老师放的讲义和链接，学生真的打得开：讲义里直接写的网址能点，网盘的提取码看得到；手机上很长的网址和标题不会被截掉。
test("a student can read a lecture and open the links a teacher put in a section, extraction code included", async ({ pilot }) => {
  const { teacher, student, courseId, chapterId, sectionId } = pilot;
  const put = (blockType: string, payload: unknown) =>
    api(teacher.request, "post", "/api/lms/content-blocks", { courseId, chapterId, sectionId, slot: "pre", blockType, payload });
  const lectureUrl = `https://pan.example.com/s/${"1abc".repeat(30)}`;
  await put("markdown", { content: `# 复利\n课件：${lectureUrl}，提取码1234` });
  await put("resource", { title: `ch1-${"slides".repeat(20)}`, url: "链接: https://pan.example.com/s/2def?pwd=5678 提取码: 5678" });

  await student.goto(`/courses/${courseId}`);
  await student.getByRole("button", { name: "讲义", exact: true }).click();
  await expect(student.getByRole("link", { name: lectureUrl })).toHaveAttribute("href", lectureUrl);
  await expect(student.getByText("提取码1234")).toBeVisible();
  await expect(student.getByRole("link", { name: /ch1-slides/ })).toHaveAttribute("href", "https://pan.example.com/s/2def?pwd=5678");
  await expect(student.getByText("提取码: 5678")).toBeVisible();

  await student.setViewportSize({ width: 375, height: 812 });
  // 每一行都会把超出的部分藏起来，所以要看里面的字有没有比这一行宽
  const cutOff = () => student.locator("article div").evaluateAll((rows) =>
    rows.filter((row) => getComputedStyle(row).overflowX === "hidden" && row.scrollWidth > row.clientWidth + 1).map((row) => row.textContent));
  await expect.poll(cutOff).toEqual([]);
});
