import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  TIM_USING_SKILL,
  TIM_REMEMBER_SKILL,
  TIM_SESSION_START_SKILL,
  TIM_HANDOFF_SKILL,
  TIM_HMEM_IMPORT_AUDIT_SKILL,
  TIM_RELEASE_BETA_SKILL,
  TIM_PROJECT_CURATE_SKILL,
  TIM_SYNC_TRIAGE_SKILL,
  TIM_SECRET_AUDIT_SKILL,
  TIM_MCP_SMOKE_SKILL,
  TIM_NEW_PROJECT_SKILL,
  getSkill,
  listSkills,
} from '../index.js';

function lineCount(text: string): number {
  return text.split('\n').length;
}

describe('weak-model skills', () => {
  it('tim-using has decision table and write example', () => {
    expect(TIM_USING_SKILL.content).toContain('tim_write');
    expect(TIM_USING_SKILL.content).toContain('tim_read');
    expect(TIM_USING_SKILL.content).toContain('tim_search');
    expect(lineCount(TIM_USING_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('tim-remember contrasts remember vs search vs read', () => {
    expect(TIM_REMEMBER_SKILL.content).toContain('tim_search');
    expect(TIM_REMEMBER_SKILL.content).toContain('tim_read');
    expect(TIM_REMEMBER_SKILL.content).toContain('tim_resume_topic');
    expect(TIM_REMEMBER_SKILL.content).not.toContain('tim_remember');
    expect(TIM_REMEMBER_SKILL.content).not.toContain('tim_guard');
    expect(lineCount(TIM_REMEMBER_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('tim-session-start covers lifecycle steps without model-driven exchange logging', () => {
    expect(TIM_SESSION_START_SKILL.content).toContain('tim hook session-start');
    expect(TIM_SESSION_START_SKILL.content).not.toContain('tim_session_start');
    expect(TIM_SESSION_START_SKILL.content).toContain('tim_load_project');
    expect(TIM_SESSION_START_SKILL.content).not.toContain('tim_session_log');
    expect(TIM_SESSION_START_SKILL.content).toMatch(/hooks log exchanges automatically/i);
    expect(lineCount(TIM_SESSION_START_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('tim-handoff describes checkpoint handoff flow', () => {
    expect(TIM_HANDOFF_SKILL.content).toContain('handoff');
    expect(TIM_HANDOFF_SKILL.content).toContain('checkpoint');
    expect(lineCount(TIM_HANDOFF_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('tim-hmem-import-audit gives agents a post-import structure checklist', () => {
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('tim import');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).not.toContain('tim_import');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('tim_load_project');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('tim_read');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('tim_update');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('direct SQL');
    expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain('Handoff');
    expect(lineCount(TIM_HMEM_IMPORT_AUDIT_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('tim-hmem-import-audit is discoverable via getSkill', () => {
    expect(getSkill('tim-hmem-import-audit')?.name).toBe('tim-hmem-import-audit');
  });

  it('tim-new-project requires an explicit bound path or intentional memory-only mode', () => {
    const packaged = readFileSync(
      new URL('../../skills/tim-new-project/SKILL.md', import.meta.url),
      'utf8',
    );
    const packagedParts = packaged.match(
      /^---\nname: (.+)\ndescription: (.+)\n---\n\n([\s\S]*)$/,
    );
    const requiredGuidance = [
      'tim_doctor',
      "TIM_DB_PATH='<doctor-db-path>' tim new-project --path <absolute-path> --name <name>",
      'memoryOnly=true',
      'unknown cwd',
      'do not guess',
      'persistent',
      "TIM_DB_PATH='/srv/Agent DB'\"'\"'s/tim.db' tim new-project",
      'Replace every apostrophe with `\'"\'"\'`, then wrap the whole value in apostrophes',
    ];

    for (const guidance of requiredGuidance) {
      expect(packaged).toContain(guidance);
      expect(TIM_NEW_PROJECT_SKILL.content).toContain(guidance);
    }
    expect(packaged).toContain('Never use `memoryOnly=true` for an unknown cwd');
    expect(TIM_NEW_PROJECT_SKILL.content).toContain('Never use `memoryOnly=true` for an unknown cwd');
    expect(packagedParts?.[1]).toBe(TIM_NEW_PROJECT_SKILL.name);
    expect(packagedParts?.[2]).toBe(TIM_NEW_PROJECT_SKILL.description);
    expect(packagedParts?.[3]).toBe(TIM_NEW_PROJECT_SKILL.content);
    expect(getSkill('tim-new-project')).toBe(TIM_NEW_PROJECT_SKILL);
  });

  it('tim-project-curate includes doctor binding fix order', () => {
    const packaged = readFileSync(
      new URL('../../skills/tim-project-curate/SKILL.md', import.meta.url),
      'utf8',
    );
    const requiredGuidance = [
      'unbound',
      'label-mismatch',
      'tim bind-project',
      'never overwrite a mismatched marker without explicit user decision',
    ];

    for (const guidance of requiredGuidance) {
      expect(packaged).toContain(guidance);
      expect(TIM_PROJECT_CURATE_SKILL.content).toContain(guidance);
    }
  });

  it('tim-hmem-import-audit requires binding and prohibits hand-written markers', () => {
    const packaged = readFileSync(
      new URL('../../skills/tim-hmem-import-audit/SKILL.md', import.meta.url),
      'utf8',
    );
    const requiredGuidance = [
      'tim bind-project',
      'memory-only',
      'never hand-write `.tim-project`',
    ];

    for (const guidance of requiredGuidance) {
      expect(packaged).toContain(guidance);
      expect(TIM_HMEM_IMPORT_AUDIT_SKILL.content).toContain(guidance);
    }
    expect(lineCount(TIM_HMEM_IMPORT_AUDIT_SKILL.content)).toBeLessThanOrEqual(50);
  });

  it('migration and beta ops skills are concise and tool-oriented', () => {
    const expectations = [
      [TIM_RELEASE_BETA_SKILL, ['npm pack --dry-run', 'git tag', 'tim snapshot']],
      [TIM_PROJECT_CURATE_SKILL, ['tim consolidate find-duplicates', 'tim_write', 'tim_move_entry']],
      [TIM_SYNC_TRIAGE_SKILL, ['tim sync status', 'TIM_SYNC_PASSPHRASE']],
      [TIM_SECRET_AUDIT_SKILL, ['metadata.secret', 'tim secret', 'tim export']],
      [TIM_MCP_SMOKE_SKILL, ['tools/list', 'tim_doctor', 'tim_write']],
    ] as const;

    for (const [skill, needles] of expectations) {
      for (const needle of needles) expect(skill.content).toContain(needle);
      expect(lineCount(skill.content)).toBeLessThanOrEqual(50);
      expect(getSkill(skill.name)?.name).toBe(skill.name);
    }
  });

  // The two lines that keep this skill from doing damage. An unscoped rename
  // rewrites every project — measured, #handoff meant different things in four
  // of them — and the head-word families it must not touch look exactly like
  // the ones it should merge.
  it('tag inventory insists on the project scope and on leaving real siblings alone', () => {
    const skill = getSkill('tim-tag-inventory');
    expect(skill).toBeDefined();
    expect(skill!.content).toContain('tim doctor');
    expect(skill!.content).toContain('tim_update');
    expect(skill!.content).toMatch(/Always pass `root`/);
    expect(skill!.content).not.toContain('tim_stats');
    expect(skill!.content).not.toContain('tim_tag_rename');
    expect(skill!.content).toContain('Distinct siblings sharing a head word');
    expect(skill!.content).toContain('**Leave alone.**');
    expect(lineCount(skill!.content)).toBeLessThanOrEqual(50);
  });

  it('skills name only the core MCP tools', () => {
    const allowed = new Set([
      'tim_load_project',
      'tim_read',
      'tim_search',
      'tim_write',
      'tim_update',
      'tim_show',
      'tim_preview_briefing',
      'tim_resume_topic',
      'tim_delete',
      'tim_doctor',
      'tim_move_entry',
      'tim_verify',
    ]);
    for (const skill of listSkills()) {
      const text = `${skill.description}\n${skill.content}`;
      for (const name of text.match(/tim_[a-z0-9_]+/g) ?? []) {
        expect(allowed.has(name), `${skill.name} names ${name}`).toBe(true);
      }
    }
  });

  it('listSkills returns all seventeen skills', () => {
    expect(listSkills().map(s => s.name)).toEqual([
      'tim-handoff',
      'tim-explain',
      'tim-using',
      'tim-remember',
      'tim-session-start',
      'tim-hmem-import-audit',
      'tim-release-beta',
      'tim-project-curate',
      'tim-sync-triage',
      'tim-secret-audit',
      'tim-mcp-smoke',
      'tim-new-project',
      'tim-resume',
      'tim-resume-topic',
      'tim-continue',
      'tim-tag-inventory',
      'tim-relate-projects',
      'tim-cross-project',
    ]);
  });
});
