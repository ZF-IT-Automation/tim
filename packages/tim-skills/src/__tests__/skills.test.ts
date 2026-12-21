// Structure of the shipped skill folders. The folders are the only copy of the
// skills: the installer copies them and the MCP server serves them, so what is
// checked here is what reaches an agent. Wording is not pinned.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TOOL_DEFS } from 'tim-mcp';
import { RETIRED_SKILLS, SKILLS_DIR } from '../index.js';

const SKILLS = [
  'tim-continue',
  'tim-cross-project',
  'tim-feedback',
  'tim-handoff',
  'tim-learning',
  'tim-new-project',
  'tim-project-curate',
  'tim-relate-projects',
  'tim-secret-audit',
  'tim-troubleshoot',
  'tim-using',
];

const FRONTMATTER = /^---\nname: (.+)\ndescription: (.+)\n---\n/;
const TOOL_NAMES = new Set(TOOL_DEFS.map(def => def.name));

/** Every entry below a skill folder, symlinks not followed. */
function entries(skill: string): fs.Dirent[] {
  return fs.readdirSync(path.join(SKILLS_DIR, skill), { withFileTypes: true, recursive: true });
}

/** Path and text of every file in a skill folder. */
function files(skill: string): { file: string; text: string }[] {
  return entries(skill)
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return { file, text: fs.readFileSync(file, 'utf8') };
    });
}

describe('shipped skills', () => {
  it('are exactly the eleven skills', () => {
    expect(fs.readdirSync(SKILLS_DIR).sort()).toEqual(SKILLS);
  });

  it('packs only index from dist, so stale output of the retired TypeScript mirror cannot ship', () => {
    const root = path.join(SKILLS_DIR, '..');
    // ponytail: `files` names dist/index.* alone; a second source module needs its own entry there.
    expect(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).files).toEqual(['dist/index.*', 'skills/**/*']);
    expect(fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.ts'))).toEqual(['index.ts']);
  });

  it('no current skill carries a retired name', () => {
    expect(SKILLS.filter(name => RETIRED_SKILLS.includes(name))).toEqual([]);
  });

  describe.each(SKILLS)('%s', skill => {
    const dir = path.join(SKILLS_DIR, skill);

    it('SKILL.md has a name and a description as its only frontmatter, one line each', () => {
      const raw = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
      const frontmatter = raw.match(FRONTMATTER);
      expect(frontmatter, 'frontmatter must be exactly name and description').not.toBeNull();
      const [, name, description] = frontmatter!;
      expect(name).toBe(skill);
      expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(description.length).toBeGreaterThanOrEqual(1);
      expect(description.length).toBeLessThanOrEqual(1024);
      expect(raw.replace(/\n$/, '').split('\n').length).toBeLessThanOrEqual(80);
    });

    it('contains no symlink', () => {
      expect(entries(skill).filter(entry => entry.isSymbolicLink()).map(entry => entry.name)).toEqual([]);
    });

    it('uses nothing that only one host understands', () => {
      for (const { file, text } of files(skill)) {
        expect(text, file).not.toContain('${CLAUDE_');
        expect(text, file).not.toContain('allowed-tools');
      }
    });

    it('links only to files inside its own folder', () => {
      for (const { file, text } of files(skill)) {
        for (const [, target] of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
          if (/^([a-z][a-z0-9+.-]*:|#)/i.test(target)) continue;
          const resolved = path.resolve(path.dirname(file), target.split('#')[0]);
          expect(path.relative(dir, resolved).startsWith('..'), `${file} links outside its folder: ${target}`).toBe(false);
          expect(fs.existsSync(resolved), `${file} links to a missing file: ${target}`).toBe(true);
        }
      }
    });

    it('names no retired skill', () => {
      for (const { file, text } of files(skill)) {
        expect(RETIRED_SKILLS.filter(name => text.includes(name)), file).toEqual([]);
      }
    });

    it('names only tools the MCP server registers', () => {
      for (const { file, text } of files(skill)) {
        const unknown = (text.match(/tim_[a-z0-9_]+/g) ?? []).filter(name => !TOOL_NAMES.has(name));
        expect(unknown, file).toEqual([]);
      }
    });
  });
});
