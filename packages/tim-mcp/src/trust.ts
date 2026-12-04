// Read-time trust annotations: staleness by age and drift against the project repo.
// Annotations are additive fields on the returned entry — the stored row is never
// modified by reading it.

import { SCHEMA_KINDS, isStale, staleDays, daysSinceLastVerified, type Entry } from 'tim-core';
import { entryDrift } from 'tim-hooks';

export interface StaleInfo {
  lastVerified: string;   // ISO — verified_at, else updated_at, else created_at
  daysSince: number;
}

export type TrustAnnotated = Entry & {
  /** Plain words, only for entries that describe current state (Interfaces, open tasks/bugs). */
  warning?: string;
  stale?: StaleInfo;
  /** Commits in the project repo since the entry's last update or tim_verify. */
  provenance_drift?: { commitsSince: number; since: string };
};

/**
 * `repo` is the entry's project repo (falls back to nothing: no count, no warning).
 * `warn: false` for nested children: a section read must not print one warning per task.
 */
export function annotateTrust(entry: Entry, repo: string | undefined, opts: { warn?: boolean } = {}): TrustAnnotated {
  const kind = typeof entry.metadata.kind === 'string' ? entry.metadata.kind : undefined;
  if (kind && SCHEMA_KINDS.has(kind)) return entry;

  const verifiedAt =
    typeof entry.metadata.verified_at === 'string' ? entry.metadata.verified_at : undefined;
  const lastVerified = verifiedAt ?? entry.updatedAt ?? entry.createdAt;
  const daysSince = daysSinceLastVerified(entry);

  const annotated: TrustAnnotated = { ...entry };
  if (isStale(entry, staleDays())) {
    annotated.stale = { lastVerified, daysSince };
  }

  const drift = entryDrift(entry, repo);
  if (drift) {
    annotated.provenance_drift = { commitsSince: drift.commitsSince, since: drift.since };
    if (drift.warning && opts.warn !== false) annotated.warning = drift.warning;
  }

  return annotated.stale || annotated.provenance_drift ? annotated : entry;
}
