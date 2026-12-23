const PICTURE_EXTENSIONS = ["png", "jpg", "jpeg"];

/**
 * 老师设置的附件类型 → 真正能交的文件后缀。
 * 「image」是编辑已发布设置时存的「图片」，要换成具体后缀；jpg 和 jpeg 是同一种图片（手机照片常叫 .jpeg），允许一个就都允许。
 */
export function attachmentExtensions(types: string[] | null | undefined): string[] {
  const extensions = (types ?? [])
    .map((type) => type.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean)
    .flatMap((type) => (type === "image" ? PICTURE_EXTENSIONS : type === "jpg" || type === "jpeg" ? ["jpg", "jpeg"] : [type]));
  return [...new Set(extensions)];
}

/** 勾选或取消一种类型；「图片」一次管三个后缀 */
export function toggleAttachmentType(types: string[], type: string): string[] {
  const group = attachmentExtensions([type]);
  const current = attachmentExtensions(types);
  return group.some((ext) => current.includes(ext))
    ? current.filter((ext) => !group.includes(ext))
    : [...current, ...group];
}

/** 主观题每人最多交几个附件。老师目前不能改，新建任务和作答页都按这个数写 */
export const MAX_ATTACHMENTS = 5;
