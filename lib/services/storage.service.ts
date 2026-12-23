import { writeFile, mkdir, unlink, readFile } from "fs/promises";
import { join, extname, resolve, sep } from "path";
import { v4 as uuidv4 } from "uuid";
import { beijingDate } from "@/lib/utils/beijing-date";

export interface StorageProvider {
  save(file: Buffer, originalName: string, contentType: string): Promise<{ filePath: string; fileSize: number }>;
  delete(filePath: string): Promise<void>;
  getUrl(filePath: string): string;
}

// 本地磁盘存储
class LocalStorageProvider implements StorageProvider {
  private basePath: string;

  constructor() {
    this.basePath = process.env.FILE_STORAGE_PATH || "./data/uploads";
  }

  async save(file: Buffer, originalName: string, contentType: string): Promise<{ filePath: string; fileSize: number }> {
    void contentType;
    const ext = extname(originalName);
    const safeName = `${uuidv4()}${ext}`;
    const dateDir = beijingDate(new Date());
    const dir = join(this.basePath, dateDir);

    await mkdir(dir, { recursive: true });
    const fullPath = join(dir, safeName);
    await writeFile(fullPath, file);

    return {
      filePath: `${dateDir}/${safeName}`,
      fileSize: file.length,
    };
  }

  async delete(filePath: string): Promise<void> {
    const fullPath = join(this.basePath, filePath);
    await unlink(fullPath).catch(() => {});
  }

  getUrl(filePath: string): string {
    return `/api/files/${filePath}`;
  }
}

// 允许的文件类型
// 说明：application/msword（旧版 .doc, OLE2）已纳入白名单——由 word-extractor 纯 JS 解析正文，
// 见 document-ingestion.service.ts 的 "doc" 分支。
const ALLOWED_TYPES: Record<string, string[]> = {
  image: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  pdf: ["application/pdf"],
  spreadsheet: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel", "text/csv"],
  word: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
  ],
  text: ["text/plain", "text/markdown"],
  zip: ["application/zip", "application/x-zip-compressed"],
  document: [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
    "text/csv",
    "text/plain",
    "text/markdown",
    "application/zip",
    "application/x-zip-compressed",
    "image/jpeg",
    "image/png",
    "image/webp",
  ],
};

export function validateFile(
  contentType: string,
  fileSize: number,
  allowedTypes: string[]
): { valid: boolean; error?: string; code?: string } {
  const maxSize = 20 * 1024 * 1024; // 20MB
  if (fileSize > maxSize) {
    return { valid: false, error: "文件大小不能超过 20MB" };
  }

  const allowed = allowedTypes.flatMap((t) => ALLOWED_TYPES[t] || []);
  if (allowed.length > 0 && !allowed.includes(contentType)) {
    return { valid: false, error: `不支持的文件类型: ${contentType}` };
  }

  return { valid: true };
}

// 单例
let storageInstance: StorageProvider | null = null;

export function getStorage(): StorageProvider {
  if (!storageInstance) {
    storageInstance = new LocalStorageProvider();
  }
  return storageInstance;
}

export async function readStoredFile(filePath: string): Promise<Buffer> {
  const base = resolve(process.env.FILE_STORAGE_PATH || "./data/uploads");
  const fullPath = resolve(base, filePath);
  if (!fullPath.startsWith(base + sep) || filePath.includes("\\") || filePath.includes("\0")) throw new Error("INVALID_PATH");
  return readFile(fullPath);
}
