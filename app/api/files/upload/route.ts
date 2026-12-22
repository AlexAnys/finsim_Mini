import { prisma } from "@/lib/db/prisma";
import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/guards";
import { getStorage, validateFile } from "@/lib/services/storage.service";
import { created, validationError, validationErrorWithCode, serverError } from "@/lib/api-utils";
import { recordServerFailure } from "@/lib/services/server-failure-log";

export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if (result.error) return result.error;

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return validationError("请选择要上传的文件");
    }

    const allowedTypes = ["image", "pdf", "word", "spreadsheet", "text"];
    const validation = validateFile(file.type, file.size, allowedTypes);
    if (!validation.valid) {
      return validation.code
        ? validationErrorWithCode(validation.code, validation.error!)
        : validationError(validation.error!);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const storage = getStorage();
    const { filePath, fileSize } = await storage.save(buffer, file.name, file.type);

    const upload = await prisma.fileUpload.create({ data: { ownerId: result.session.user.id, filePath, fileName: file.name, fileSize, contentType: file.type } });
    return created({
      uploadId: upload.id,
      filePath,
      fileName: file.name,
      fileSize,
      contentType: file.type,
      url: storage.getUrl(filePath),
    });
  } catch (err) {
    console.error("File upload error:", err);
    recordServerFailure(err, { user: result.session.user });
    return serverError("文件上传失败");
  }
}
