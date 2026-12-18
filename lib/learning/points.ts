import { z } from "zod";
type Point = { points: number; label: string };
/** Free prose keeps the original rubric. A checklist must exactly exhaust the subjective portion. */
export function parsePoints(description: string | undefined | null, budget: number): Point[] | null {
  const lines = (description ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.some((line) => /^\d+\s*分\s*[|｜]/.test(line))) return [];
  if (lines.length > 8) return null;
  const points: Point[] = [];
  for (const line of lines) {
    const match = /^([1-9]\d{0,2})\s*分\s*[|｜]\s*(.+)$/.exec(line);
    if (!match || points.some((p) => p.label === match[2])) return null;
    points.push({ points: Number(match[1]), label: match[2] });
  }
  return points.reduce((s, p) => s + p.points, 0) === budget ? points : null;
}
const schema = z.object({
  criterionId: z.string(),
  comment: z.string().trim().min(1),
  nextStep: z.string().optional(),
  uncertain: z.boolean().optional(),
  decisions: z
    .array(z.object({ point: z.number().int().positive(), met: z.boolean(), sources: z.array(z.string().max(32)).max(4) }))
    .max(8),
});
export function readDecision(points: Point[], raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return null;
  const { decisions, ...base } = parsed.data;
  if (decisions.length !== points.length) return null;
  const sources = new Set<string>();
  let score = 0;
  const summary: string[] = [];
  for (const [i, p] of points.entries()) {
    const hit = decisions.find((d) => d.point === i + 1);
    if (!hit || (hit.met && !hit.sources.length)) return null;
    if (hit.met) score += p.points;
    for (const id of hit.sources) sources.add(id);
    summary.push(i + 1 + " · " + p.label + " " + (hit.met ? p.points : 0) + "/" + p.points);
  }
  return { ...base, decisions, score, sources: [...sources], comment: summary.join("。") + "。" + base.comment };
}
