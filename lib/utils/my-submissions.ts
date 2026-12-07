import type { RawSubmissionLite } from "@/lib/utils/grades-transforms";

const PAGE_SIZE = 100; // /api/submissions caps pageSize at 100
const MAX_PAGES = 50;

/**
 * The signed-in student's own submissions, every page of them. Averages and counts built from only the
 * first page would quietly go wrong once a student has more than 100 submissions.
 */
export async function fetchAllMySubmissions(fetchImpl: typeof fetch = fetch): Promise<RawSubmissionLite[]> {
  const items: RawSubmissionLite[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchImpl(`/api/submissions?pageSize=${PAGE_SIZE}&page=${page}`);
    const json = await res.json();
    if (!json?.success) throw new Error(json?.error?.message || "加载失败");
    items.push(...(json.data?.items ?? []));
    if (page >= (json.data?.totalPages ?? 1)) break;
  }
  return items;
}
