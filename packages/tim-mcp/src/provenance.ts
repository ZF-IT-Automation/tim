// Git provenance for memory entries. Captured at the MCP layer because
// only the MCP process knows the agent's cwd; the store stays git-free.
// Shells out once per capture. Drift is counted by time against the project repo
// (tim-hooks entryDrift), not from this hash: the hash is gone after a rebase and only
// resolves in the repo the MCP server happens to run in.

import { execFileSync } from 'node:child_process';

const GIT_OPTS = { timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] };

export interface Provenance {
  commit: string;      // short hash at write time
  branch?: string;
}

export function captureProvenance(cwd: string): Provenance | null {
  try {
    const out = execFileSync(
      'git',
      ['-c', 'core.abbrev=7', 'log', '-1', '--format=%h%n%D'],
      { cwd, ...GIT_OPTS },
    ).toString().trim();
    if (!out) return null;
    const lines = out.split('\n').map(s => s.trim()).filter(Boolean);
    const commit = lines[0];
    if (!commit) return null;
    let branch: string | undefined;
    const refLine = lines[1];
    if (refLine) {
      const headMatch = refLine.match(/HEAD -> ([^,]+)/);
      branch = headMatch?.[1]?.trim();
      if (!branch && refLine !== 'HEAD') {
        branch = refLine.split(',')[0]?.trim();
      }
    }
    return branch ? { commit, branch } : { commit };
  } catch {
    return null; // not a repo, no git binary, or timeout — provenance is best-effort
  }
}
