import * as path from 'node:path';

/**
 * The shipped skill folders, one per skill: `<name>/SKILL.md` plus optional
 * supporting files. This folder is the only copy of the skills; the installer
 * and the MCP server both read it.
 */
export const SKILLS_DIR = path.join(__dirname, '..', 'skills');

/**
 * Names TIM shipped as skills and no longer does. The installer removes TIM's
 * copy of each from a host skill dir; no current skill may take one of these names.
 */
export const RETIRED_SKILLS: readonly string[] = [
  'tim-session-start',
  'tim-hmem-import-audit',
  'tim-mcp-smoke',
  'tim-release-beta',
  'tim-resume',
  'tim-resume-topic',
  'tim-remember',
  'tim-tag-inventory',
  'tim-explain',
  'tim-sync-triage',
];
