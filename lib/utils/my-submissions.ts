import type { RawSubmissionLite } from "@/lib/utils/grades-transforms";

const PAGE_SIZE = 100; // /api/submissions caps pageSize at 100
const MAX_PAGES = 50;

/**
 * Every page of /api/submissions for the given filter (empty = the signed-in student's own). Averages,
 * counts and score rosters built from only the first page quietly go wrong past 100 submissions.
 */
export async function fetchAllSubmissionPages<T = RawSubmissionLite>(
  filter = "",
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchImpl(`/api/submissions?${filter ? `${filter}&` : ""}pageSize=${PAGE_SIZE}&page=${page}`);
    const json = await res.json();
    if (!json?.success) throw new Error(json?.error?.message || "加载失败");
    items.push(...(json.data?.items ?? []));
    if (page >= (json.data?.totalPages ?? 1)) break;
  }
  return items;
}

/** The signed-in student's own submissions, every page of them. */
export function fetchAllMySubmissions(fetchImpl: typeof fetch = fetch): Promise<RawSubmissionLite[]> {
  return fetchAllSubmissionPages<RawSubmissionLite>("", fetchImpl);
}
