import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getSkillsDelivery, loadConfig, type SkillsDelivery } from 'tim-core';
import { RETIRED_SKILLS, SKILLS_DIR } from 'tim-skills';

type SkillTarget = { skill: string; target: string };

export interface UpdateSkillsResult {
  copied: SkillTarget[];
  /** TIM's own copies that were deleted: retired skills, and in delivery mode "mcp" the current ones. */
  removed: SkillTarget[];
  skipped: string[];
}

export type SkillsHost = 'claude' | 'codex' | 'cursor' | 'hermes' | 'opencode' | 'gemini';

/** Hosts that load skills from an MCP server; in delivery mode "mcp" they get no file copies. */
const MCP_SKILL_HOSTS: SkillsHost[] = ['claude', 'opencode'];

// The MCP hosts go first: in mode "mcp" their copies are removed before another host,
// whose skills dir or skill entries link into theirs, gets its files.
// ponytail: `setup-agent --host claude|opencode` handles that one host, so a host linked
// into it is without skills until its own run or the next `tim update-skills`; compare
// real paths in syncHost if that bites.
const HOSTS: SkillsHost[] = [...MCP_SKILL_HOSTS, 'codex', 'hermes', 'cursor', 'gemini'];

function skillNames(srcRoot: string): string[] {
  return fs.readdirSync(srcRoot).filter(name => {
    const p = path.join(srcRoot, name);
    return fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'SKILL.md'));
  });
}

export function copySkillsTo(srcRoot: string, skillsBase: string): SkillTarget[] {
  if (!fs.existsSync(skillsBase)) fs.mkdirSync(skillsBase, { recursive: true });
  const copied: SkillTarget[] = [];
  for (const name of skillNames(srcRoot)) {
    const from = path.join(srcRoot, name);
    // A host dir can be a symlink to a shared skills dir (~/.claude/skills/x ->
    // ~/.config/opencode/skills/x); cpSync refuses to overwrite a symlink, so copy
    // into its target.
    const dest = path.join(skillsBase, name);
    // A dangling link (its target was a TIM copy removed from another host) cannot be
    // written through: replace it.
    if (!fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    const to = fs.existsSync(dest) ? fs.realpathSync(dest) : dest;
    fs.cpSync(from, to, { recursive: true });
    copied.push({ skill: name, target: to });
  }
  return copied;
}

/**
 * TIM's copy of a skill: a real directory (a symlink is someone's own arrangement
 * and is not followed) whose SKILL.md frontmatter names the folder. A folder that
 * only shares the name is the user's and stays.
 */
function isTimCopy(dir: string): boolean {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return false;
    const frontmatter = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    return frontmatter?.[1].match(/^name:\s*(\S+)\s*$/m)?.[1] === path.basename(dir);
  } catch {
    return false;
  }
}

/**
 * Delete TIM's copies of the named skills from a host skill dir, and a link under one
 * of those names whose target is gone (it pointed at a TIM copy removed elsewhere).
 */
export function removeSkillCopies(skillsBase: string, names: readonly string[], danglingOnly = false): SkillTarget[] {
  const removed: SkillTarget[] = [];
  for (const name of names) {
    const target = path.join(skillsBase, name);
    const dangling = fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() && !fs.existsSync(target);
    if (!dangling && (danglingOnly || !isTimCopy(target))) continue;
    fs.rmSync(target, { recursive: true });
    removed.push({ skill: name, target });
  }
  return removed;
}

export function resolveHostSkillsBase(host: SkillsHost): string {
  const home = process.env.HOME || os.homedir();
  switch (host) {
    case 'claude': return path.join(home, '.claude', 'skills');
    case 'codex': return path.join(process.env.CODEX_HOME ?? path.join(home, '.codex'), 'skills');
    case 'hermes': return path.join(home, '.hermes', 'skills');
    case 'cursor': return path.join(home, '.cursor', 'skills');
    case 'opencode': return path.join(home, '.config', 'opencode', 'skills');
    case 'gemini': return path.join(home, '.gemini', 'skills');
  }
}

/** False when this host takes TIM's skills from the MCP server only (delivery mode "mcp"). */
export function hostGetsSkillFiles(host: SkillsHost, delivery: SkillsDelivery): boolean {
  return !(delivery === 'mcp' && MCP_SKILL_HOSTS.includes(host));
}

/** Names TIM may delete on this host: the retired skills, and the current ones where no files go. */
function removableNames(host: SkillsHost, delivery: SkillsDelivery): string[] {
  return hostGetsSkillFiles(host, delivery) ? [...RETIRED_SKILLS] : [...RETIRED_SKILLS, ...skillNames(SKILLS_DIR)];
}

function syncHost(host: SkillsHost, delivery: SkillsDelivery): UpdateSkillsResult {
  const base = resolveHostSkillsBase(host);
  const removed = removeSkillCopies(base, removableNames(host, delivery));
  if (hostGetsSkillFiles(host, delivery)) {
    return { copied: copySkillsTo(SKILLS_DIR, base), removed, skipped: [] };
  }
  return {
    copied: [],
    removed,
    skipped: [`${host}: skills.delivery is "mcp", this host loads TIM's skills from the TIM MCP server; no files copied`],
  };
}

export function updateSkillsForHost(host: SkillsHost): UpdateSkillsResult {
  return syncHost(host, getSkillsDelivery(loadConfig()));
}

export function updateSkills(): UpdateSkillsResult {
  const delivery = getSkillsDelivery(loadConfig());
  const result: UpdateSkillsResult = { copied: [], removed: [], skipped: [] };
  // A host is installed when its config dir (the skills dir's parent) exists.
  const hosts = HOSTS.filter(host => fs.existsSync(path.dirname(resolveHostSkillsBase(host))));
  for (const host of hosts) {
    const part = syncHost(host, delivery);
    result.copied.push(...part.copied);
    result.removed.push(...part.removed);
    result.skipped.push(...part.skipped);
  }
  // A link into another host's copy only dangles once that host has been handled: sweep the
  // links again (real folders were settled above, and a shared dir may hold another host's files).
  for (const host of hosts) {
    result.removed.push(...removeSkillCopies(resolveHostSkillsBase(host), removableNames(host, delivery), true));
  }
  if (hosts.length === 0) result.skipped.push('No supported hosts detected');
  return result;
}
