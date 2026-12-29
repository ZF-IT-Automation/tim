import type { TimStore } from 'tim-store';
import type { Entry, SearchOptions } from 'tim-core';
import { KIND_EXCHANGE, resolveSearchAsOf } from 'tim-store';
import { buildBoundedSearchResponse, clampSearchRequest } from './search-response.js';

/** Turns after entries, in the places those leave; from limit 5 on, a fifth is kept for turns. */
export function placeTurnsLast(hits: Entry[], limit: number): Entry[] {
  const turns = hits.filter(e => e.metadata.kind === KIND_EXCHANGE);
  const entries = hits.filter(e => e.metadata.kind !== KIND_EXCHANGE);
  const kept = entries.slice(0, limit - Math.min(turns.length, Math.floor(limit / 5)));
  return [...kept, ...turns].slice(0, limit);
}

/**
 * Recorded turns are short and repeat a subject's words, so bm25 puts them above the
 * decision they talk about: six turns pushed it off the page. Two searches, because one
 * list cut at topK may hold nothing but turns.
 */
export async function searchTurnsLast(
  store: TimStore,
  options: SearchOptions & { topK: number },
): Promise<Entry[]> {
  const entries = await store.search({ ...options, excludeKinds: [KIND_EXCHANGE] });
  // The filter: a project the query names is put on top of either list.
  const turns = (await store.search({ ...options, includeKinds: [KIND_EXCHANGE] }))
    .filter(e => e.metadata.kind === KIND_EXCHANGE);
  return placeTurnsLast([...entries, ...turns], options.topK);
}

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
    results = await searchTurnsLast(store, {
      query,
      ftsQueryMode: 'ranked',
      topK,
      project: root,
      type,
      tag,
      status,
      asOf: parsed.asOf,
      includeCommits,
    });
  }

  const response = {
    ...buildBoundedSearchResponse(results, excerptChars),
    ...(clamped ? { clamped } : {}),
  };

  return { response, results };
}
