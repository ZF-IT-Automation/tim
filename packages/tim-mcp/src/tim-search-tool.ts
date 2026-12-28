import type { TimStore } from 'tim-store';
import type { Entry } from 'tim-core';
import { KIND_EXCHANGE, resolveSearchAsOf } from 'tim-store';
import { buildBoundedSearchResponse, clampSearchRequest } from './search-response.js';

export interface TimSearchToolArgs {
  query?: string;
  topK?: number;
  excerptChars?: number;
  /** Accepted for compatibility. Every value is full-text search. */
  searchType?: string;
  root?: string;
  type?: string;
  tag?: string;
  status?: string;
  asOf?: string;
  includeCommits?: boolean;
}

export interface TimSearchToolResult {
  response: Record<string, unknown>;
  results: Entry[];
}

/**
 * Shared tim_search execution path for MCP server and in-process tests.
 */
export async function executeTimSearch(
  store: TimStore,
  parsed: TimSearchToolArgs,
): Promise<TimSearchToolResult> {
  const { query, root, type, tag, status, includeCommits } = parsed;
  const { topK, excerptChars, clamped } =
    clampSearchRequest(parsed.topK ?? 10, parsed.excerptChars ?? 500);

  let results: Entry[];

  if (query === undefined) {
    if (parsed.asOf !== undefined) {
      resolveSearchAsOf(parsed.asOf);
    }
    results = await store.searchByTag(tag!, topK, root, { type, status, asOf: parsed.asOf });
  } else {
    const find = (kinds: { excludeKinds?: string[]; includeKinds?: string[] }) => store.search({
      query,
      ftsQueryMode: 'ranked',
      topK,
      project: root,
      type,
      tag,
      status,
      asOf: parsed.asOf,
      includeCommits,
      ...kinds,
    });
    // Recorded turns are short and repeat a subject's words, so bm25 puts them above the
    // decision they talk about: six turns pushed it off the page. They come last, in the
    // places the entries leave, but at least a fifth so that a turn stays findable.
    const entries = await find({ excludeKinds: [KIND_EXCHANGE] });
    // The filter: a project the query names is put on top of either list.
    const turns = (await find({ includeKinds: [KIND_EXCHANGE] })).filter(e => e.metadata.kind === KIND_EXCHANGE);
    const kept = entries.slice(0, topK - Math.min(turns.length, Math.floor(topK / 5)));
    results = [...kept, ...turns].slice(0, topK);
  }

  const response = {
    ...buildBoundedSearchResponse(results, excerptChars),
    ...(clamped ? { clamped } : {}),
  };

  return { response, results };
}
