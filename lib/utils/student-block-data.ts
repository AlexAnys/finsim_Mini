/**
 * 课程内容块里哪些字段发给学生。只有讲义和资源是写给学生看的；其他类型里可能是老师写给自己看的备注，
 * 页面上不显示，也不能跟着接口发到学生的浏览器里。用允许名单：以后新加的字段默认不发。
 */
const TITLE_FIELDS = ["title", "label", "name", "duration"];
const STUDENT_FIELDS: Record<string, string[]> = {
  markdown: [...TITLE_FIELDS, "content", "url"],
  resource: [...TITLE_FIELDS, "description", "url"],
};

export function studentBlockData(blockType: string, data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const allowed = STUDENT_FIELDS[blockType] ?? TITLE_FIELDS;
  return Object.fromEntries(Object.entries(data).filter(([key]) => allowed.includes(key)));
}

/** 学生打开课程时，把每个小节的内容块过一遍 */
export function withStudentBlocks<B extends { blockType: string; data?: unknown }, S extends { contentBlocks: B[] }, C extends { sections: S[] }, T extends { chapters: C[] }>(course: T): T {
  return {
    ...course,
    chapters: course.chapters.map((chapter) => ({
      ...chapter,
      sections: chapter.sections.map((section) => ({
        ...section,
        contentBlocks: section.contentBlocks.map((block) => ({ ...block, data: studentBlockData(block.blockType, block.data) })),
      })),
    })),
  };
}
