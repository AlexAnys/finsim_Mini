import { prisma } from "@/lib/db/prisma";
import { aiGenerateJSON } from "./ai.service";
import { assertTaskNotPublished } from "./task.service";
import { z } from "zod";
import { readFile } from "fs/promises";
import { extractDocumentText } from "@/lib/services/document-ingestion.service";
import { MAX_QUESTION_POINTS } from "@/lib/utils/task-points";
import {
  buildImportParsePrompt,
  IMPORT_PARSE_PROMPT_VERSION,
} from "@/lib/ai/prompts/import-parse";

const STORAGE_BASE = (process.env.FILE_STORAGE_PATH || "./public/uploads").replace(/\/+$/, "");

const parsedQuestionsSchema = z.object({
  questions: z.array(z.object({
    type: z.enum(["single_choice", "multiple_choice", "true_false", "short_answer"]),
    prompt: z.string(),
    options: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
    correctOptionIds: z.array(z.string()).optional(),
    correctAnswer: z.string().optional(),
    points: z.number().min(1).max(MAX_QUESTION_POINTS).default(1),
    explanation: z.string().optional(),
  })),
});

export async function createImportJob(data: {
  teacherId: string;
  taskId: string;
  fileName: string;
  filePath: string;
}) {
  const job = await prisma.importJob.create({
    data: {
      teacherId: data.teacherId,
      taskId: data.taskId,
      fileName: data.fileName,
      filePath: data.filePath,
      status: "uploaded",
    },
  });

  // Start async processing
  processImportJob(job.id, data.teacherId).catch(console.error);

  return job;
}

export async function getImportJob(jobId: string) {
  return prisma.importJob.findUnique({ where: { id: jobId } });
}

async function processImportJob(jobId: string, userId: string) {
  await prisma.importJob.update({
    where: { id: jobId },
    data: { status: "processing" },
  });

  try {
    const job = await prisma.importJob.findUnique({ where: { id: jobId } });
    if (!job) throw new Error("JOB_NOT_FOUND");

    const fullPath = `${STORAGE_BASE}/${job.filePath}`;
    const buffer = await readFile(fullPath);
    const extracted = await extractDocumentText({
      buffer,
      fileName: job.fileName,
      allowOcr: true,
    });

    if (extracted.status !== "ready" || !extracted.text.trim()) {
      throw new Error(extracted.error || "无法从文件中提取文本内容");
    }

    // Truncate if too long
    const truncatedText = extracted.text.slice(0, 15000);

    // Use AI to extract questions
    const builtPrompt = buildImportParsePrompt({ truncatedText });
    const result = await aiGenerateJSON(
      "importParse",
      userId,
      builtPrompt.systemPrompt,
      builtPrompt.userPrompt,
      parsedQuestionsSchema,
      2,
      { promptVersion: IMPORT_PARSE_PROMPT_VERSION },
    );

    // 识别要一会儿，写入前再看一次：这期间发布了就一题都不写
    const questions = result.questions;
    await prisma.$transaction(async (tx) => {
      await assertTaskNotPublished(job.taskId, tx);
      const existingCount = await tx.quizQuestion.count({ where: { taskId: job.taskId } });
      await tx.quizQuestion.createMany({
        data: questions.map((q, i) => ({
          taskId: job.taskId,
          type: q.type,
          prompt: q.prompt,
          options: q.options || [],
          correctOptionIds: q.correctOptionIds || [],
          correctAnswer: q.correctAnswer || null,
          points: q.points || 1,
          explanation: q.explanation || null,
          order: existingCount + i,
        })),
      });
    });

    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "completed",
        totalQuestions: questions.length,
        processedQuestions: questions.length,
      },
    });
  } catch (error) {
    console.error("Import job processing error:", error);
    await prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: "failed",
        error: !(error instanceof Error) ? "处理失败"
          : error.message === "TASK_ALREADY_PUBLISHED" ? "导入还没完成，任务就发布了，题目没有加进去。请到任务页手动添加。"
          : error.message,
      },
    });
  }
}
