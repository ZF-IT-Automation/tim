import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { annotateTrust } from '../trust.js';
import { clearEntryDriftCache } from 'tim-hooks';
import type { Entry } from 'tim-core';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    .toString().trim();
}

function entryFixture(overrides: Partial<Entry>): Entry {
  const now = new Date().toISOString();
  return {
    id: 'x'.repeat(26),
    parentId: null,
    title: 'Fact',
    content: 'body',
    contentType: 'text',
    depth: 1,
    confidence: 1,
    createdAt: now,
    accessedAt: now,
    updatedAt: now,
    decayRate: 0,
    visibility: 1,
    tags: [],
    irrelevant: false,
    favorite: false,
    tombstonedAt: null,
    metadata: {},
    ...overrides,
  };
}

describe('annotateTrust — staleness', () => {
  const old = new Date(Date.now() - 200 * 86400_000).toISOString();

  it('marks unverified old knowledge entries stale', () => {
    const out = annotateTrust(entryFixture({ createdAt: old, updatedAt: old }), undefined);
    expect(out.stale).toBeDefined();
    expect(out.stale!.daysSince).toBeGreaterThan(90);
    expect(out.stale!.lastVerified).toBe(old);
  });

  it('respects a recent metadata.verified_at', () => {
    const out = annotateTrust(
      entryFixture({
        createdAt: old,
        updatedAt: old,
        metadata: { verified_at: new Date().toISOString() },
      }),
      undefined,
    );
    expect(out.stale).toBeUndefined();
  });

  it('never marks schema entries stale', () => {
    const out = annotateTrust(
      entryFixture({ createdAt: old, updatedAt: old, metadata: { kind: 'session' } }),
      undefined,
    );
    expect(out.stale).toBeUndefined();
  });

  it('does not mark entries at exactly 90 days stale', () => {
    const now = Date.now();
    const last = new Date(now - 90 * 86400_000).toISOString();
    const out = annotateTrust(entryFixture({ createdAt: last, updatedAt: last }), undefined);
    expect(out.stale).toBeUndefined();
  });
});

describe('annotateTrust — drift against the project repo', () => {
  let repo: string;
  const DAY = 86_400_000;
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-trust-drift-'));
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@test');
    git(repo, 'config', 'user.name', 'test');
    // 12 commits over the last 6 days, oldest first.
    for (let n = 12; n >= 1; n--) {
      const date = new Date(Date.now() - n * 12 * 3600_000).toISOString();
      fs.writeFileSync(path.join(repo, 'f.txt'), String(n));
      git(repo, 'add', '.');
      execFileSync('git', ['commit', '-q', '-m', `c${n}`], {
        cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
    }
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  const interfaces = (updatedAt: string, metadata: Record<string, unknown> = {}) =>
    entryFixture({ title: 'Interfaces', createdAt: updatedAt, updatedAt, metadata: { kind: 'interfaces', ...metadata } });

  it('warns in plain words on an Interfaces entry the repo moved past', () => {
    clearEntryDriftCache();
    const out = annotateTrust(interfaces(iso(7 * DAY)), repo);
    expect(out.provenance_drift).toMatchObject({ commitsSince: 12 });
    expect(out.warning).toMatch(/^Possibly out of date: last updated \d{4}-\d\d-\d\d \(7 days ago\), 12 commits in .* since\. /);
    expect(out.warning).toContain(`tim_verify({id:"${'x'.repeat(26)}"})`);
  });

  it('says nothing for an entry updated or verified after the last commit', () => {
    clearEntryDriftCache();
    expect(annotateTrust(interfaces(iso(60_000)), repo).warning).toBeUndefined();
    const verified = annotateTrust(interfaces(iso(7 * DAY), { verified_at: iso(60_000) }), repo);
    expect(verified.warning).toBeUndefined();
    expect(verified.provenance_drift).toBeUndefined();
  });

  it('counts but never warns on dated history (logs, decisions)', () => {
    clearEntryDriftCache();
    const out = annotateTrust(entryFixture({ createdAt: iso(7 * DAY), updatedAt: iso(7 * DAY) }), repo);
    expect(out.provenance_drift).toMatchObject({ commitsSince: 12 });
    expect(out.warning).toBeUndefined();
  });

  it('warns on open tasks only, and only at the top of a read', () => {
    clearEntryDriftCache();
    const task = (status: string) => entryFixture({
      createdAt: iso(7 * DAY), updatedAt: iso(7 * DAY), metadata: { task: { status } },
    });
    expect(annotateTrust(task('in_progress'), repo).warning).toContain('12 commits');
    expect(annotateTrust(task('done'), repo).warning).toBeUndefined();
    expect(annotateTrust(task('todo'), repo, { warn: false }).warning).toBeUndefined();
  });

  it('a few commits within two weeks are not drift yet', () => {
    clearEntryDriftCache();
    // 30 h ago: 2 commits since, 1 day — below both bars.
    const out = annotateTrust(interfaces(iso(30 * 3600_000)), repo);
    expect(out.provenance_drift).toMatchObject({ commitsSince: 2 });
    expect(out.warning).toBeUndefined();
  });

  it('no repo, no count', () => {
    expect(annotateTrust(interfaces(iso(7 * DAY)), undefined).provenance_drift).toBeUndefined();
    expect(annotateTrust(interfaces(iso(7 * DAY)), '/nonexistent/repo').provenance_drift).toBeUndefined();
  });
});
