import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { copySkillsTo, resolveHostSkillsBase, updateSkills } from '../update-skills.js';

describe('update-skills host target paths', () => {
  it('uses os homedir when HOME is unavailable', () => {
    const originalHome = process.env.HOME;
    delete process.env.HOME;
    try {
      expect(resolveHostSkillsBase('claude')).toMatch(/\/\.claude\/skills$/);
      expect(resolveHostSkillsBase('claude')).not.toBe('.claude/skills');
      expect(resolveHostSkillsBase('codex')).toMatch(/\/\.codex\/skills$/);
      expect(resolveHostSkillsBase('hermes')).toMatch(/\/\.hermes\/skills$/);
      expect(resolveHostSkillsBase('cursor')).toMatch(/\/\.cursor\/skills$/);
    } finally {
      process.env.HOME = originalHome;
    }
  });

  it('copies into the target of a symlinked skill dir', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-skills-'));
    const src = path.join(root, 'src', 'tim-x');
    const shared = path.join(root, 'shared', 'tim-x');
    const host = path.join(root, 'host');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(shared, { recursive: true });
    fs.mkdirSync(host);
    fs.writeFileSync(path.join(src, 'SKILL.md'), 'new');
    fs.writeFileSync(path.join(shared, 'SKILL.md'), 'old');
    fs.symlinkSync(shared, path.join(host, 'tim-x'));

    copySkillsTo(path.join(root, 'src'), host);

    expect(fs.lstatSync(path.join(host, 'tim-x')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(shared, 'SKILL.md'), 'utf8')).toBe('new');
  });

  it('replaces a dangling symlink with a real folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-skills-'));
    const src = path.join(root, 'src', 'tim-x');
    const host = path.join(root, 'host');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(host);
    fs.writeFileSync(path.join(src, 'SKILL.md'), 'new');
    fs.symlinkSync(path.join(root, 'gone', 'tim-x'), path.join(host, 'tim-x'));

    copySkillsTo(path.join(root, 'src'), host);

    expect(fs.lstatSync(path.join(host, 'tim-x')).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(host, 'tim-x', 'SKILL.md'), 'utf8')).toBe('new');
  });
});

describe('update-skills on a home with hosts', () => {
  const HOSTS = ['.claude', '.codex', '.cursor', '.gemini', '.config/opencode'];
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-home-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('CODEX_HOME', path.join(home, '.codex'));
    for (const dir of HOSTS) fs.mkdirSync(path.join(home, dir), { recursive: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const skillDir = (host: string, skill: string) => path.join(home, host, 'skills', skill);
  const installed = (host: string, skill = 'tim-using') => fs.existsSync(path.join(skillDir(host, skill), 'SKILL.md'));

  function setDelivery(delivery: string): void {
    fs.mkdirSync(path.join(home, '.tim'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tim', 'config.json'), JSON.stringify({ skills: { delivery } }));
  }

  /** A skill folder as TIM installs it: SKILL.md whose frontmatter names the folder. */
  function writeSkill(dir: string, name = path.basename(dir)): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\n\nbody\n`);
  }

  it('updates every installed host and skips the missing ones', () => {
    const result = updateSkills();
    for (const dir of HOSTS) expect(installed(dir, 'tim-relate-projects'), dir).toBe(true);
    expect(fs.existsSync(path.join(home, '.hermes'))).toBe(false);
    expect(result.copied.length).toBe(HOSTS.length * 11);
    expect(result.removed).toEqual([]);
  });

  it("removes TIM's copy of a retired skill and reports it", () => {
    const retired = skillDir('.claude', 'tim-resume');
    writeSkill(retired);
    const result = updateSkills();
    expect(fs.existsSync(retired)).toBe(false);
    expect(result.removed).toEqual([{ skill: 'tim-resume', target: retired }]);
  });

  it('keeps a folder with a retired name that is not a TIM skill copy', () => {
    const noSkillMd = skillDir('.claude', 'tim-explain');
    fs.mkdirSync(noSkillMd, { recursive: true });
    fs.writeFileSync(path.join(noSkillMd, 'notes.md'), 'mine');
    const otherName = skillDir('.claude', 'tim-remember');
    writeSkill(otherName, 'my-remember');
    const result = updateSkills();
    expect(fs.existsSync(path.join(noSkillMd, 'notes.md'))).toBe(true);
    expect(fs.existsSync(path.join(otherName, 'SKILL.md'))).toBe(true);
    expect(result.removed).toEqual([]);
  });

  it('does not follow a symlink with a retired name', () => {
    const shared = path.join(home, 'shared', 'tim-mcp-smoke');
    writeSkill(shared);
    const link = skillDir('.claude', 'tim-mcp-smoke');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(shared, link);
    const result = updateSkills();
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(shared, 'SKILL.md'))).toBe(true);
    expect(result.removed).toEqual([]);
  });

  it('removes a symlink with a retired name whose target is gone', () => {
    const link = skillDir('.claude', 'tim-mcp-smoke');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(home, 'gone', 'tim-mcp-smoke'), link);
    const result = updateSkills();
    expect(fs.lstatSync(link, { throwIfNoEntry: false })).toBeUndefined();
    expect(result.removed).toEqual([{ skill: 'tim-mcp-smoke', target: link }]);
  });

  it.each(['both', 'mcp'])('leaves no dangling link when a host links into another host\'s copies (delivery %s)', delivery => {
    setDelivery(delivery);
    // Claude's entries are links to OpenCode's copies: one retired skill, one current.
    for (const skill of ['tim-resume', 'tim-using']) {
      writeSkill(skillDir('.config/opencode', skill));
      fs.mkdirSync(path.dirname(skillDir('.claude', skill)), { recursive: true });
      fs.symlinkSync(skillDir('.config/opencode', skill), skillDir('.claude', skill));
    }
    updateSkills();
    const entries = fs.readdirSync(path.join(home, '.claude', 'skills'));
    const dangling = entries.filter(e => !fs.existsSync(skillDir('.claude', e)));
    expect(dangling).toEqual([]);
    expect(entries).not.toContain('tim-resume');
    expect(installed('.claude')).toBe(delivery === 'both');
  });

  it.each(['both', 'mcp'])("leaves the user's own skill folder alone (delivery %s)", delivery => {
    setDelivery(delivery);
    const own = skillDir('.claude', 'my-skill');
    writeSkill(own);
    const result = updateSkills();
    expect(fs.existsSync(path.join(own, 'SKILL.md'))).toBe(true);
    expect(result.removed).toEqual([]);
  });

  it('delivery "mcp" removes TIM\'s copies on Claude Code and OpenCode and still copies to the other hosts', () => {
    updateSkills();
    expect(installed('.claude') && installed('.config/opencode')).toBe(true);
    const userEdited = skillDir('.claude', 'tim-handoff');
    fs.rmSync(userEdited, { recursive: true });
    fs.mkdirSync(userEdited);
    fs.writeFileSync(path.join(userEdited, 'SKILL.md'), 'no frontmatter: not a TIM copy any more');

    setDelivery('mcp');
    const result = updateSkills();

    for (const host of ['.claude', '.config/opencode']) {
      expect(installed(host), host).toBe(false);
      expect(result.copied.some(c => c.target.startsWith(path.join(home, host))), host).toBe(false);
    }
    for (const host of ['.codex', '.cursor', '.gemini']) expect(installed(host), host).toBe(true);
    expect(fs.existsSync(path.join(userEdited, 'SKILL.md'))).toBe(true);
    // 11 on OpenCode, 10 on Claude Code: the folder that stopped being a TIM copy stays.
    expect(result.removed.length).toBe(21);
    expect(result.removed).toContainEqual({ skill: 'tim-using', target: skillDir('.claude', 'tim-using') });
    expect(result.copied.length).toBe(3 * 11);
    expect(result.skipped.join('\n')).toMatch(/claude.*"mcp"/);
  });

  it('delivery "mcp": a host whose skill links point at OpenCode\'s copies gets real folders', () => {
    updateSkills();
    const linked = skillDir('.codex', 'tim-using');
    fs.rmSync(linked, { recursive: true });
    fs.symlinkSync(skillDir('.config/opencode', 'tim-using'), linked);

    setDelivery('mcp');
    updateSkills();

    expect(installed('.config/opencode')).toBe(false);
    expect(installed('.codex')).toBe(true);
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(false);
  });

  it('delivery "mcp": a skills dir that OpenCode shares with a host that needs files keeps the skills', () => {
    fs.mkdirSync(path.join(home, '.codex', 'skills'));
    fs.symlinkSync(path.join(home, '.codex', 'skills'), path.join(home, '.config', 'opencode', 'skills'));
    setDelivery('mcp');
    const result = updateSkills();
    expect(installed('.codex')).toBe(true);
    expect(result.removed).toEqual([]);
  });

  // "bogus": an invalid value behaves as "both".
  it.each(['both', 'files', 'bogus'])('delivery "%s" copies to every host', delivery => {
    setDelivery(delivery);
    const result = updateSkills();
    for (const host of HOSTS) expect(installed(host), host).toBe(true);
    expect(result.copied.length).toBe(HOSTS.length * 11);
    expect(result.removed).toEqual([]);
  });
});
