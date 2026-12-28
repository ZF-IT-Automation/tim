#!/usr/bin/env node
// TIM CLI

import {
  TimStore,
  SessionManager,
  ErrorLogger,
  resolveProjectBindingLabel,
  getCurrentVersion,
  isSchemaMigrationPendingError,
  formatMemoryHealthLines,
  reapEmptySessions,
  reapSessionsById,
  formatEmptySessionReapLine,
  EMPTY_SESSION_REAP_CAP,
} from 'tim-store';
import { loadConfig, getTimDir, normalizeLegacyTypeTag, resolveActiveSession, resolveActiveSessionId, type Entry, type TimConfigFile } from 'tim-core';
import {
  runCheckpointWithSummarizerSpawn,
  runSessionEnd,
  runHarnessSessionEnd,
  runSessionStart,
  findMarker,
  findMarkerOptionsFromEnv,
  getDirectiveHookMaxTokens,
  buildLoadDirective,
  buildSessionDirective,
  collectDirectiveBriefing,
  type DirectiveBriefing,
  recoverProjectBinding,
  collectBindingReport,
  bindUnboundBindings,
  formatBindingFindingLine,
  formatStalePathLine,
  formatBindOutcomeLine,
  rebalanceBatch,
  afterExchangeLogged,
  validateMarkerAgainstStore,
  repairPhantomProjectBinding,
  readMarker,
  writeMarker,
  runPromptSubmit,
  runFeedbackNudge,
  runClaudeStop,
  runCodexNotify,
  parseCodexNotifyArgs,
  maybeSpawnSummarizer,
  isSummarizerChild,
  isTeamupWorker,
  readSummarizerHealth,
  type ProjectMarker,
} from 'tim-hooks';
import { buildTimMcpEntry, installMcpEntryForHosts } from './install.js';
import { cmdUserInit, cmdUserProfile, cmdUpdateSkills } from './user.js';
import { tim_export, tim_import, repairImportFlags, repairProjectKind, exportToMarkdown, migrateTagsToTypes, migrateRetireDeprecatedTags, migrateSystemTurn } from 'tim-migrate';
import { cmdSync } from './sync-cli.js';
import { cmdSnapshot } from './snapshot.js';
import { cmdRestore } from './restore.js';
import { cmdCompactErrorLog } from './compact-error-log.js';
import { requiresSnapshot } from './safety.js';
import { runStatusline } from './statusline.js';
import { cmdRecordCommit } from './record-commit.js';
import { cmdNewProject } from './new-project.js';
import { cmdConsolidate } from './consolidate.js';
import { cmdProject } from './project.js';
import { auditSummarizerHealth, ensureSummarizerChain } from './summarizer-health.js';
import { auditTimHooks } from './hook-audit.js';
import { auditHarnessDbPaths } from './harness-db-audit.js';
import {
  collectProjectSchemaReport,
  formatProjectSchemaFindingLine,
  formatProjectSchemaOutcomeLine,
  needsSchemaRepair,
  repairProjectSchemas,
} from './project-schema-repair.js';
import { cmdSecret } from './secret.js';
import { runReleaseCheck } from './release-check.js';
import { cmdMigrateFromHmem } from './migrate-from-hmem.js';
import { cmdSetupAgent } from './setup-agent.js';
import { cmdViewer } from './viewer.js';
import { exitOnDamagedDb } from 'tim-mcp';
import { cmdOpenWork, cmdRead } from './open-work.js';
import { NEW_PROJECT_ALIASES, MissingOptionValueError, hasBooleanFlag, parseArgs, valueOptionsFor } from './args.js';
import { agentSessionStartEnvelope, promptSubmitEnvelope, sessionStartEnvelope, readJsonStdin } from './claude-hook-io.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getDbPath } from './db-path.js';
import { resolveHookProject } from './hook-project.js';

function defaultLiveDbPath(): string {
  return path.resolve(path.join(os.homedir(), '.tim', 'tim.db'));
}

/** Workers must not migrate the live ~/.tim/tim.db — use a copy via TIM_DB_PATH. */
function assertWorkerMayMigrateSchema(dbPath: string): void {
  if (process.env.TEAMUP_WORKER !== '1') return;
  if (path.resolve(dbPath) === defaultLiveDbPath()) {
    console.error(
      'Refusing to migrate the live TIM database while running as a team-up worker.\n' +
      `Resolved DB: ${path.resolve(dbPath)}\n` +
      'Set TIM_DB_PATH to a database copy, or run migrate-schema outside TEAMUP_WORKER=1.',
    );
    process.exit(1);
  }
}

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function buildStaleMarkerDirective(projectLabel: string, markerDir: string): string {
  return [
    `⚠️ Stale TIM project marker (.tim-project in ${markerDir}): ${projectLabel} does not exist in the configured TIM store.`,
    `ACTION: run tim bind-project --label <P00XX> --cwd "${markerDir}" to repair it, ` +
      `or remove ${path.join(markerDir, '.tim-project')} explicitly.`,
  ].join('\n');
}

function buildMigrationPendingDirective(gateMessage: string): string {
  return [
    `⚠️ TIM is not available in this session: the store's schema is behind this build.`,
    gateMessage,
    `ACTION: tell the user to run "tim migrate-schema" (it backs the database up first). ` +
      `Until then every TIM tool call will fail with the same message.`,
  ].join('\n');
}

const HELP_ALIASES: Readonly<Record<string, string>> = { h: 'help' };

function hasHelpFlag(args: string[], command: string, subcommand?: string): boolean {
  return hasBooleanFlag(args, 'help', {
    valueOptions: valueOptionsFor(command, subcommand),
    aliases: command === 'new-project' ? NEW_PROJECT_ALIASES : HELP_ALIASES,
  });
}

const COMMAND_HELP: Record<string, string> = {
  init: 'Usage: tim init',
  doctor: 'Usage: tim doctor [--bind] [--repair-schema] [--project <P00XX>]',
  stats: 'Usage: tim stats',
  'resolve-project':
    'Usage: tim resolve-project [--cwd <dir>] [--walk-up] [--format label|json|directive]',
  'resolve-session':
    'Usage: tim resolve-session [--session <id>] [--cwd <dir>] [--format label|directive|json]\n' +
    'Without --session: the session of the calling agent (TIM_SESSION_ID, CLAUDE_CODE_SESSION_ID).',
  'bind-project': 'Usage: tim bind-project --label <P00XX> [--cwd <dir>]',
  'new-project':
    'Usage: tim new-project --path <dir> --name <string> [--no-git] [--confirm]',
  project:
    'Usage: tim project <relate|unrelate|related|describe|interfaces> ...',
  'project relate': 'Usage: tim project relate [<A>] <B>  (A defaults to this directory\'s project; label, alias or name)',
  'project unrelate': 'Usage: tim project unrelate [<A>] <B>',
  'project related': 'Usage: tim project related [<A>]',
  'project describe': 'Usage: tim project describe [<P>] "<text>"',
  'project interfaces': 'Usage: tim project interfaces [<P>] [--set-file <file|-> | --set "<text>"]',
  'record-commit':
    'Usage: tim record-commit [--cwd <dir>] [--project <label>] [--session <id>] [--hash <sha>] [--message <text>] [--diff <stat>] [--author <name>] [--date <iso>] [--branch <name>]',
  hook: 'Usage: tim hook <session-start|session-end|log|prompt-submit|claude-session-start|agent-session-start|claude-session-end|claude-stop|cursor-stop|codex-notify> [options]',
  'hook session-start':
    'Usage: tim hook session-start --session <id> [--agent <name>] [--cwd <path>] [--harness <name>] [--project <label>] [--tool <name>] [--model <name>] [--task-summary <text>]',
  'hook session-end': 'Usage: tim hook session-end --session <id>',
  'hook log':
    'Usage: tim hook log --session <id> --user <text> --agent <text> [--cwd <path>]',
  'hook prompt-submit': 'Usage: tim hook prompt-submit < Claude UserPromptSubmit JSON',
  'hook claude-session-start':
    'Usage: tim hook claude-session-start < Claude SessionStart JSON',
  'hook claude-session-end':
    'Usage: tim hook claude-session-end < Claude SessionEnd JSON',
  'hook agent-session-start': 'Usage: tim hook agent-session-start < Codex/Cursor/Hermes session-start JSON',
  'hook claude-stop': 'Usage: tim hook claude-stop < Claude Stop JSON',
  'hook cursor-stop': 'Usage: tim hook cursor-stop < Cursor stop/sessionEnd JSON',
  'hook codex-notify': "Usage: tim hook codex-notify '<Codex agent-turn-complete JSON>'",
  checkpoint: 'Usage: tim checkpoint [--session <id>] [--handoff-note <text>] [--json]\n' +
    'Without --session: the session of the calling agent (TIM_SESSION_ID, CLAUDE_CODE_SESSION_ID).',
  rebalance: 'Usage: tim rebalance --session <id> [--cwd <dir>]',
  statusline:
    'Usage: tim statusline [--cwd <dir>] [--session <id>]',
  export: 'Usage: tim export [path.hmem] [--format hmem|text]',
  import:
    'Usage: tim import <path.hmem> [--dry-run] [--deduplicate] [--repair-flags] [--no-snapshot-check]',
  'migrate-from-hmem':
    'Usage: tim migrate-from-hmem <path.hmem> [--deduplicate] [--no-deduplicate] [--dry-run]',
  'migrate-schema': 'Usage: tim migrate-schema',
  migrate: 'Usage: tim migrate <tags-to-types|project-kind|retire-deprecated-tags|system-turn> [options]',
  'migrate tags-to-types':
    'Usage: tim migrate tags-to-types [--dry-run] [--sample-limit <count>]',
  'migrate project-kind': 'Usage: tim migrate project-kind [--dry-run]',
  'migrate retire-deprecated-tags':
    'Usage: tim migrate retire-deprecated-tags [--dry-run] [--sample-limit <count>]',
  'migrate system-turn': 'Usage: tim migrate system-turn [--dry-run]',
  'reap-checkpoints': 'Usage: tim reap-checkpoints',
  snapshot:
    'Usage: tim snapshot [--db <path>] [--out <path>] [--prune-hours <hours>] [--max-bytes <n>] [--no-symlink] [--quiet]',
  restore:
    'Usage: tim restore [--from <path>] [--db <path>] [--list] [--dry-run] [--force]',
  'compact-error-log':
    'Usage: tim compact-error-log [--db <path>] [--max-entries <n>] [--vacuum] [--dry-run]',
  'release-check': 'Usage: tim release-check [--beta] [--json] [--skip-tests <true|false>]',
  'setup-agent':
    'Usage: tim setup-agent --host claude|codex|cursor|hermes [--dry-run]',
  sync: 'Usage: tim sync <connect|disconnect|push|pull|owner|status|audit|repair|dev> [options]',
  'sync connect':
    'Usage: tim sync connect [--server-url <url>] [--user-id <id>] [--token <token>] [--passphrase <text>] [--register] [--tier free|pro]',
  'sync disconnect': 'Usage: tim sync disconnect',
  'sync push': 'Usage: tim sync push [--passphrase <text>] [--secret-passphrase <text>] [--deadline <ms>]',
  'sync pull': 'Usage: tim sync pull [--passphrase <text>] [--secret-passphrase <text>] [--deadline <ms>]',
  'sync owner': 'Usage: tim sync owner [--once] [--interval <ms>] [--deadline <ms>] [--passphrase <text>] [--secret-passphrase <text>]',
  'sync status': 'Usage: tim sync status',
  'sync audit': 'Usage: tim sync audit --json',
  'sync repair': 'Usage: tim sync repair',
  'sync dev': 'Usage: tim sync dev [--port <number>]',
  'root-entries':
    'Usage: tim root-entries [--type <type>] [--tag <tag>] [--format json|content]',
  consolidate: 'Usage: tim consolidate <find-duplicates|find-decay|run|status> [options]',
  'consolidate find-duplicates':
    'Usage: tim consolidate find-duplicates --project <P00XX> [--threshold <number>]',
  'consolidate find-decay':
    'Usage: tim consolidate find-decay --project <P00XX> [--access-days <days>] [--access-count <count>] [--verified-days <days>]',
  'consolidate run': 'Usage: tim consolidate run --project <P00XX>',
  'consolidate status': 'Usage: tim consolidate status --project <P00XX>',
  secret: 'Usage: tim secret <set|status|list|unlock> [args]',
  'secret set': 'Usage: tim secret set <id>',
  'secret status': 'Usage: tim secret status <id>',
  'secret list': 'Usage: tim secret list',
  'secret unlock': 'Usage: tim secret unlock [--secret-passphrase <text>] --salt <sync-salt>',
  'open-work': 'Usage: tim open-work',
  read: 'Usage: tim read <id>... [--json]',
  viewer:
    'Usage: tim viewer [--port <number>] [--host 127.0.0.1] [--db <path>] [--show-secrets]',
  sessions: 'Usage: tim sessions reap [--dry-run] [--project <P00XX>] [--ids <file>]',
  'sessions reap':
    'Usage: tim sessions reap [--dry-run] [--project <P00XX>] [--ids <file>]',
  user: 'Usage: tim user <init|profile>',
  'user init': 'Usage: tim user init',
  'user profile': 'Usage: tim user profile',
  'update-skills': 'Usage: tim update-skills',
  '--version': 'Usage: tim --version',
};

function printCommandHelp(cmd: string, subcommand?: string): void {
  const normalizedCommand = cmd === '-v' ? '--version' : cmd;
  const subcommandKey =
    subcommand && subcommand !== '-h' && subcommand !== '--help'
      ? `${normalizedCommand} ${subcommand}`
      : normalizedCommand;
  const help = COMMAND_HELP[subcommandKey] ?? COMMAND_HELP[normalizedCommand];
  if (help) {
    console.log(help);
    return;
  }

  console.log(`Unknown command: ${normalizedCommand}\n`);
  printRootHelp();
}

function printRootHelp(): void {
  console.log(`TIM — Theoretically Infinite Memory

Usage: tim <command>

Commands:
  init                     Initialize TIM
  doctor                   Run diagnostics
  stats                    Show memory statistics
  resolve-project          Resolve the nearest project marker
  resolve-session          Resolve a session's project
  bind-project             Bind a directory to a project
  new-project              Create and bind a TIM project
  project                  Relate projects, describe them, set their Interfaces
  record-commit            Record a git commit
  hook session-start       Start a new session
  hook session-end         End a session and run checkpoint
  hook log                 Log a single exchange to a session
  checkpoint               Create a manual checkpoint
  rebalance                Rebalance exchange batches
  statusline               Print the one-line TIM status
  export                   Export TIM memory
  import                   Import TIM memory
  migrate-from-hmem        Run guided hmem migration
  migrate-schema           Apply pending database schema migrations
  migrate                  Run metadata migrations
  reap-checkpoints         Reap checkpoints whose session already has a summarizer rollup
  snapshot                 Snapshot the TIM database
  restore                  Restore the TIM database
  compact-error-log        Rebuild a bloated error_log (stop writers first)
  release-check            Run release verification
  setup-agent              Install TIM for an agent host
  sync connect             Connect to o9k-sync server
  sync disconnect          Remove local sync configuration
  sync push                Push unacked staging to server
  sync pull                Pull remote changes
  sync owner               Drain sync on an interval (one owner per database)
  sync status              Show sync configuration and health
  sync audit               Read-only sync diagnostic (--json)
  sync repair              Archive unbound state and start a null cursor
  sync dev                 Start local dev sync server (port 3100)
  user init                Create the human profile scaffold
  user profile             Show the human profile tree summary
  update-skills            Copy TIM skills to detected hosts, remove retired ones
  root-entries             List root entries
  consolidate              Run memory consolidation
  secret                   Manage secret entry metadata
  viewer                   Browse the entry tree in a local read-only web UI
  sessions reap            Reap empty session skeletons
  open-work                List every project's open tasks, bugs and ideas as JSON
  read <id>...             Print entries with body and children as JSON
  --help                   Show this help`);
}

async function cmdInit() {
  const timDir = getTimDir();
  const config = loadConfig();
  const dbPath = getDbPath(config);
  const mcpEntry = buildTimMcpEntry(dbPath);

  ensureDir(timDir);
  const existed = fs.existsSync(dbPath);
  const store = new TimStore(dbPath);

  try {
    await store.registerAgent('Default Agent', 'default');
    console.log('✓ Agent registered: "default"');
  } catch {}

  const { installed, skipped } = installMcpEntryForHosts(mcpEntry, true);
  if (installed.length > 0) {
    for (const i of installed) {
      console.log(`✓ MCP config: ${i.tool} → ${i.path}`);
    }
  }
  for (const s of skipped) {
    console.error(`⚠ Skipped ${s.tool} (${s.path}): ${s.reason}`);
  }
  if (installed.length === 0) {
    const mcpConfig = {
      mcpServers: {
        tim: mcpEntry,
      },
    };
    fs.writeFileSync(
      path.join(timDir, 'mcp.json'),
      JSON.stringify(mcpConfig, null, 2),
    );
    console.log(`✓ MCP config written: ${timDir}/mcp.json`);
  }

  console.log(ensureSummarizerChain());

  const health = await store.health();
  console.log(`✓ Database ${existed ? 'kept' : 'created'}: ${dbPath}`);
  console.log(`✓ Health: ${health.totalEntries} entries, FTS5=${health.ftsIntegrity ? 'OK' : 'BROKEN'}`);
  console.log(installed.length > 0
    ? '\nTIM ready. Restart the connected agents to load it.'
    : `\nTIM ready. Connect your MCP client to ${timDir}/mcp.json`);

  store.close();
}

async function cmdDoctor(args: string[] = []) {
  const { flags } = parseArgs(args, { valueOptions: valueOptionsFor('doctor') });
  const doBind = flags.bind === 'true';
  const doRepairSchema = flags['repair-schema'] === 'true';
  const projectFilter = flags.project;
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  const health = await store.health();
  const stats = await store.stats();
  const agents = await store.getAgents();
  const bindingReport = await collectBindingReport(store);

  console.log('═══ TIM Doctor ═══');
  console.log(`DB: ${getDbPath(config)}`);
  console.log(`Entries: ${stats.totalEntries} | Edges: ${stats.totalEdges}`);
  console.log(`Confidence avg: ${stats.avgConfidence?.toFixed(2) ?? 'N/A'}`);
  console.log(`Status: ${health.status}`);
  console.log(`Broken links: ${health.brokenLinks}`);
  console.log(`Orphan entries: ${health.orphanEntries}`);
  console.log(`FTS5: ${health.ftsIntegrity ? '✓' : '✗ BROKEN'}`);
  console.log(`Agents: ${agents.map(a => a.label).join(', ') || 'none'}`);
  if (stats.oldestEntry) console.log(`Oldest: ${stats.oldestEntry}`);
  if (stats.newestEntry) console.log(`Newest: ${stats.newestEntry}`);
  console.log(`Stale (>30d): ${stats.staleCount}`);
  const lastSchemaMigration = store.getDb().prepare(`
    SELECT timestamp, args_json FROM error_log
    WHERE tool = 'schema_migration'
    ORDER BY id DESC LIMIT 1
  `).get() as { timestamp: string; args_json: string } | undefined;
  if (lastSchemaMigration) {
    try {
      const args = JSON.parse(lastSchemaMigration.args_json) as { from: number; to: number };
      // Stored as UTC ISO; doctor is read by a human at their own clock.
      const when = new Date(lastSchemaMigration.timestamp)
        .toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' });
      console.log(`schema moved ${args.from} → ${args.to} at ${when}`);
    } catch {
      // Malformed log row — skip; absence of a clean line is fine.
    }
  }
  if (health.memory) {
    console.log('\nMemory coverage:');
    for (const line of formatMemoryHealthLines(health.memory)) {
      console.log(`  ${line}`);
    }
  }
  const watch = readSummarizerHealth();
  if (watch) {
    console.log(
      `  Summarizer watch (${watch.checkedAt}): ${watch.staleSessions} stale session(s), ` +
      `${watch.staleExchanges} exchange(s)` + (watch.oldestIdleSince ? `, idle since ${watch.oldestIdleSince}` : '') +
      (watch.staleSessions > 0 && watch.lastFail ? `\n    last failure: ${watch.lastFail}` : ''),
    );
  }
  if (health.issues.length) {
    console.log('\n⚠ Issues:');
    health.issues.forEach(i => console.log(`  - ${i}`));
  }
  console.log(`\nTop tags: ${stats.topTags.slice(0, 5).map(t => `${t.tag}(${t.count})`).join(', ') || 'none'}`);

  const errorStats = new ErrorLogger(store.getDb()).getStats({ hours: 24, limit: 5 });
  console.log(`\nErrors (24h): ${errorStats.totalErrors} | Rate: ${errorStats.errorRate}/h`);
  errorStats.alerts.forEach(a => console.log(`  ⚠ ${a}`));
  // Zod validation errors are pretty-printed JSON; flattened they stay scannable.
  errorStats.topErrors.forEach(e =>
    console.log(`  ${e.count}x ${e.error.replace(/\s+/g, ' ').slice(0, 120)}`),
  );

  console.log('\nBindings:');
  if (bindingReport.projects.length === 0 && bindingReport.stalePaths.length === 0) {
    console.log('  (none)');
  } else {
    for (const finding of bindingReport.projects) {
      console.log(formatBindingFindingLine(finding));
    }
    for (const stale of bindingReport.stalePaths) {
      console.log(formatStalePathLine(stale));
    }
  }

  if (doBind) {
    const outcomes = await bindUnboundBindings(store, bindingReport.projects);
    console.log('\nBind:');
    if (outcomes.length === 0) {
      console.log('  (none)');
    } else {
      for (const outcome of outcomes) {
        console.log(formatBindOutcomeLine(outcome));
      }
    }
  }

  const summarizer = await auditSummarizerHealth(store, config);
  console.log('\nSummarizer:');
  if (summarizer.healthy) {
    console.log(`  ✓ chain: ${summarizer.firstEntry} (+${summarizer.chainLength - 1} fallback(s))`);
  } else {
    console.log(
      summarizer.chainLength === 0
        ? '  ✗ no chain configured'
        : `  ⚠ chain: ${summarizer.firstEntry} (+${summarizer.chainLength - 1} fallback(s))`,
    );
    summarizer.issues.forEach(i => console.log(`  - ${i}`));
  }

  // Projects created before the schema became authoritative are missing sections.
  // Report always; only change the DB behind the explicit --repair-schema opt-in.
  const schemaReport = await collectProjectSchemaReport(store, projectFilter);
  console.log('\nProject schema:');
  if (schemaReport.length === 0) {
    console.log('  (none)');
  } else {
    const incomplete = schemaReport.filter(needsSchemaRepair);
    for (const finding of schemaReport) {
      console.log(formatProjectSchemaFindingLine(finding));
    }
    if (incomplete.length > 0 && !doRepairSchema) {
      console.log(
        `  Fix: tim doctor --repair-schema${projectFilter ? ` --project ${projectFilter}` : ''} ` +
          '(adds missing sections and retitles mistitled ones; custom sections are kept)',
      );
    }
  }

  if (doRepairSchema) {
    const outcomes = await repairProjectSchemas(store, schemaReport);
    console.log('\nSchema repair:');
    if (outcomes.length === 0) {
      console.log('  (nothing to add)');
    } else {
      for (const outcome of outcomes) {
        console.log(formatProjectSchemaOutcomeLine(outcome));
      }
    }
  }

  const harnessDb = auditHarnessDbPaths(getDbPath(config));
  if (harnessDb.length > 0) {
    const wrong = harnessDb.filter(f => !f.matches);
    console.log('\nHarness DB paths:');
    if (wrong.length === 0) {
      console.log(`  ✓ ${harnessDb.length} config(s) point at this DB`);
    } else {
      for (const finding of wrong) {
        console.log(`  ✗ ${finding.configPath} → ${finding.configured}`);
      }
      console.log('  Agents using these read and write a different database than the one above.');
    }
  }

  const hooks = auditTimHooks();
  if (hooks.length > 0) {
    const broken = hooks.filter(h => h.problem);
    const fragile = hooks.filter(h => !h.problem && h.fragile);
    console.log('\nAgent hooks:');
    if (broken.length === 0 && fragile.length === 0) console.log(`  ✓ ${hooks.length} TIM hook(s) can start`);
    for (const h of broken) console.log(`  ✗ ${h.host} ${h.event}: ${h.problem} — ${h.command}`);
    if (fragile.length > 0) {
      console.log(`  ⚠ ${fragile.length} hook(s) call bare \`tim\` — they break when the host's PATH lacks it`);
    }
    const hosts = [...new Set([...broken, ...fragile].map(h => h.host))];
    if (hosts.length > 0) console.log(`  Fix: ${hosts.map(h => `tim setup-agent --host ${h}`).join(' · ')}`);
  }

  store.close();
}

async function cmdStats() {
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  const stats = await store.stats();
  console.log(JSON.stringify(stats, null, 2));
  store.close();
}

/**
 * Marker at `cwd` → full session-start directive. Shared by `resolve-project
 * --format directive` and the `hook claude-session-start` entry point. Returns null
 * when there is no marker (callers stay silent and exit 0).
 *
 * `recordsTurns`: the caller's host has a turn-end hook, which registers the session itself.
 * Without one, or where that hook finds no marker, only tim_load_project binds the session.
 */
async function buildStartDirectiveForCwd(cwd: string, walkUp?: boolean, recordsTurns = false): Promise<string | null> {
  // A briefing injected into a summarizer child ends up in the text being summarized.
  if (isSummarizerChild()) return null;
  const envOpts = findMarkerOptionsFromEnv() ?? {};
  const located = findMarker(cwd, { ...envOpts, walkUp: walkUp ?? envOpts.walkUp ?? false });
  if (!located) return null;

  const { marker, dir } = located;
  const config = loadConfig();
  let store: TimStore;
  try {
    store = new TimStore(getDbPath(config));
  } catch (error) {
    // The migration gate refuses on purpose and its message carries the fix. Every
    // caller of this function swallows throws (hooks fail soft, the shell script
    // drops stderr), so the one deliberate refusal has to come back as directive
    // content instead. Anything else keeps failing soft.
    if (isSchemaMigrationPendingError(error)) return buildMigrationPendingDirective(error.message);
    throw error;
  }
  try {
    const validated = await validateMarkerAgainstStore(marker, store);
    let projectLabel = validated?.project ?? null;

    if (!projectLabel) {
      const recovered = await repairPhantomProjectBinding(store, dir);
      if (recovered) {
        writeMarker(dir, { project: recovered });
        projectLabel = recovered;
      }
    }

    if (!projectLabel) return buildStaleMarkerDirective(marker.project, dir);

    const binding = await resolveProjectBindingLabel(store, projectLabel);
    // The directive must carry substance, not just an instruction — a model that
    // never calls tim_load_project still gets briefed. Failure stays silent so a
    // start hook is never blocked by a briefing problem.
    //
    // No past work: this is an automatic path. The previous session was chosen by
    // recency alone, so it was noise whenever the new session was about something
    // else. The tim-continue skill renders it on demand, `tim_resume_topic` by topic.
    const briefing = await collectDirectiveBriefing(
      store,
      projectLabel,
      getDirectiveHookMaxTokens(config),
      false,
    ).catch(() => undefined);
    const reapedNotice = await emptySessionReapNotice(store, projectLabel, dir);
    return buildLoadDirective(
      projectLabel,
      dir,
      binding,
      withReapNotice(briefing, reapedNotice),
      !(recordsTurns && await resolveHookProject(store, '', cwd) === projectLabel),
    );
  } finally {
    store.close();
  }
}

function withReapNotice(
  briefing: DirectiveBriefing | undefined,
  notice: string | undefined,
): DirectiveBriefing | undefined {
  if (!notice) return briefing;
  return { ...(briefing ?? {}), reapedNotice: notice };
}

/** Same-project empty skeletons, capped so a start hook stays fast. */
async function emptySessionReapNotice(
  store: TimStore,
  projectId: string,
  cwd: string,
): Promise<string | undefined> {
  if (isTeamupWorker()) return undefined;
  try {
    const result = await reapEmptySessions(store, {
      projectIds: [projectId],
      currentSessionId: resolveActiveSessionId({ cwd }),
      cap: EMPTY_SESSION_REAP_CAP,
    });
    return formatEmptySessionReapLine(result.reaped.length) ?? undefined;
  } catch (err) {
    console.error(
      `[tim] empty-session reap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

async function cmdResolveProject(args: string[]) {
  const { flags } = parseArgs(args, { valueOptions: valueOptionsFor('resolve-project') });
  const cwd = flags.cwd ?? process.cwd();
  const format = flags.format ?? 'label';

  const envOpts = findMarkerOptionsFromEnv() ?? {};
  const walkUp =
    flags['walk-up'] !== undefined ? flags['walk-up'] === 'true' : (envOpts.walkUp ?? false);

  if (format === 'directive') {
    const directive = await buildStartDirectiveForCwd(cwd, walkUp);
    if (directive) process.stdout.write(directive);
    return; // no marker → silent skip, exit 0
  }

  const located = findMarker(cwd, { ...envOpts, walkUp });
  if (!located) return; // no marker (or corrupt nearest) → silent skip, exit 0

  const { marker, dir } = located;
  if (format === 'json') {
    console.log(JSON.stringify({ ...marker, dir }));
    return;
  }

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  try {
    const validated = await validateMarkerAgainstStore(marker, store);
    let projectLabel = validated?.project ?? null;

    if (!projectLabel) {
      const recovered = await repairPhantomProjectBinding(store, dir);
      if (recovered) {
        writeMarker(dir, { project: recovered });
        projectLabel = recovered;
      }
    }

    if (!projectLabel) {
      // Phantom and unrepaired — do not echo as a live binding.
      process.stdout.write(`${marker.project}?`);
    } else {
      process.stdout.write(projectLabel);
    }
  } finally {
    store.close();
  }
}

type SessionLookup =
  | { ok: true; id: string; source: string; project: string; entry: Entry }
  | { ok: false; message: string };

/**
 * The TIM session named by --session, else the calling agent's own (TIM_SESSION_ID,
 * CLAUDE_CODE_SESSION_ID — both per process). The cwd-matched session cache is only a
 * guess (another session in the same directory within the hour wins it): `writes`
 * refuses it and names the candidate, a read labels it. An id TIM does not know is an
 * error that says where the id came from. ~/.tim/claude-session is not read — nothing writes it.
 */
async function lookupSession(
  store: TimStore,
  flagSession: string | undefined,
  cwd: string,
  writes: boolean,
): Promise<SessionLookup> {
  const active = resolveActiveSession({ sessionIdArg: flagSession, cwd, useSessionCache: false })
    ?? resolveActiveSession({ cwd, useEnv: false });
  if (!active) {
    return {
      ok: false,
      message: 'No session id: pass --session <id>. TIM_SESSION_ID and CLAUDE_CODE_SESSION_ID are unset, so this is not an agent session TIM can name.',
    };
  }
  const guessed = active.source !== '--session' && active.source !== 'TIM_SESSION_ID' && active.source !== 'CLAUDE_CODE_SESSION_ID';
  if (guessed) {
    if (writes) {
      return {
        ok: false,
        message: `No session id: TIM_SESSION_ID and CLAUDE_CODE_SESSION_ID are unset. ${active.source} guesses ${active.id} (the last session started in this directory within the hour), which may be another session's. Pass --session ${active.id} only if it is yours.`,
      };
    }
    active.source = `guess: ${active.source}, last session started in this directory within the hour`;
  }
  const id = store.resolveSessionAlias(active.id);
  const entry = await store.read(id, { includeChildren: false });
  if (!entry || entry.metadata.kind !== 'session') {
    return { ok: false, message: `TIM has no session ${active.id} (from ${active.source}).` };
  }
  const project = typeof entry.metadata.project_ref === 'string' ? entry.metadata.project_ref.trim() : '';
  return { ok: true, id, source: active.source, project, entry };
}

async function cmdResolveSession(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('resolve-session'),
  });
  const cwd = flags.cwd ?? process.cwd();
  const format = flags.format ?? 'label';

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  try {
    const found = await lookupSession(store, flags.session?.trim() || undefined, cwd, false);
    if (!found.ok) {
      console.error(found.message);
      process.exitCode = 1;
      return;
    }
    const projectRef = found.project;

    if (format === 'json') {
      console.log(JSON.stringify({ sessionId: found.id, source: found.source, project: projectRef || null, cwd }));
    } else if (!projectRef) {
      console.error(`Session ${found.id} (from ${found.source}) is not bound to a project.`);
      process.exitCode = 1;
    } else if (format === 'directive') {
      const binding = await resolveProjectBindingLabel(store, projectRef);
      // Automatic path as well — structure and open work only, see above.
      const briefing = await collectDirectiveBriefing(
        store,
        projectRef,
        getDirectiveHookMaxTokens(config),
        false,
      ).catch(() => undefined);
      process.stdout.write(buildSessionDirective(projectRef, cwd, binding, briefing));
    } else {
      process.stdout.write(projectRef);
    }
  } finally {
    store.close();
  }
}

async function cmdBindProject(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('bind-project'),
  });
  const cwd = flags.cwd ?? process.cwd();
  const label = flags.label;
  if (!label) {
    console.error('Usage: tim bind-project --label <P00XX> [--cwd <dir>]');
    process.exit(1);
  }
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  try {
    const result = await recoverProjectBinding(store, {
      label,
      path: cwd,
    });
    console.log(result.alreadyBound
      ? `Already bound .tim-project → ${result.label} at ${result.projectPath}`
      : `Wrote .tim-project → ${result.label} at ${result.projectPath}`);
  } finally {
    store.close();
  }
}

async function cmdHook(args: string[]) {
  // Agent CLIs the summarizer runs are hook-registered sessions of their own. Logging
  // their turns would store the summarizer's prompt as a user exchange and spawn a
  // fresh summarizer off it — so every hook no-ops inside the summarizer process tree.
  if (isSummarizerChild()) return;
  const sub = args[0];
  // Workers must not start sessions or log exchanges, but they still read the
  // project's rules: the start briefing is read-only, so it stays on for them
  // (as tim-session-start.sh always did).
  const startBriefing = sub === 'claude-session-start' || sub === 'agent-session-start';
  if (isTeamupWorker() && !startBriefing) return;

  if (sub === 'claude-session-start') {
    try {
      const payload = await readJsonStdin();
      const cwd = typeof payload?.cwd === 'string' ? payload.cwd.trim() : '';
      if (!cwd) return;

      // Walk up: Claude reports the workspace root, but sessions often start in a
      // subdirectory of the marked repo.
      const directive = await buildStartDirectiveForCwd(cwd, true, true);
      if (directive) {
        process.stdout.write(JSON.stringify(sessionStartEnvelope(directive)));
      }
    } catch {
      // Claude hooks fail soft: no context, diagnostics, or nonzero exit.
    }
    return;
  }

  // Codex and Cursor: the same directive as tim-session-start.sh, without its jq and
  // PATH dependencies, in the envelope each harness reads.
  if (sub === 'agent-session-start') {
    try {
      const payload = (await readJsonStdin()) ?? {};
      const cwd = [payload.cwd, payload.workspace]
        .find((v): v is string => typeof v === 'string' && v.trim() !== '')?.trim() ?? process.cwd();
      // Hermes has no turn-end hook: its payload names neither the event nor a conversation.
      const recordsTurns = payload.hook_event_name === 'SessionStart' || Boolean(payload.conversation_id);
      const directive = await buildStartDirectiveForCwd(cwd, true, recordsTurns);
      if (directive) process.stdout.write(JSON.stringify(agentSessionStartEnvelope(payload, directive)));
    } catch {
      // Start hooks fail soft: no context, no nonzero exit.
    }
    return;
  }

  if (sub === 'prompt-submit') {
    try {
      const payload = await readJsonStdin();
      const prompt = typeof payload?.prompt === 'string' ? payload.prompt : '';
      const cwdRaw = typeof payload?.cwd === 'string' ? payload.cwd : '';
      const cwd = cwdRaw.trim();
      if (!prompt.trim() || !cwd) return;

      const config = loadConfig();
      if (config.hooks?.promptSubmit?.enabled === false) return;

      const store = new TimStore(getDbPath(config));
      let context: string | null = null;
      try {
        const sessionId = typeof payload?.session_id === 'string' ? payload.session_id.trim() : '';
        const projectLabel = await resolveHookProject(store, sessionId, cwd);
        // No project, no recall: an unscoped search pulls in every other project's memory.
        if (projectLabel) {
          const result = await runPromptSubmit(store, { prompt, projectLabel });
          // Outside the recall timeout race, so a slow recall cannot swallow it, and after
          // recall: the nudge is remembered as shown right before it is written, so a hook
          // killed during recall leaves it open for the next prompt.
          // A subagent's prompt (agent_id) gets none.
          const nudge = payload?.agent_id ? null : await runFeedbackNudge(store, config, {
            prompt,
            sessionId,
            transcriptPath: typeof payload?.transcript_path === 'string' ? payload.transcript_path.trim() : '',
          });
          context = [result?.context, nudge].filter(Boolean).join('\n') || null;
        }
      } finally {
        store.close();
      }

      if (context) {
        process.stdout.write(JSON.stringify(promptSubmitEnvelope(context)));
      }
    } catch {
      // Claude hooks fail soft: no context, diagnostics, or nonzero exit.
    }
    return;
  }

  if (sub === 'claude-session-end') {
    try {
      const payload = await readJsonStdin();
      if (!payload) return;

      const config = loadConfig();
      const store = new TimStore(getDbPath(config));
      try {
        await runHarnessSessionEnd(store, payload, { hooksConfig: config.hooks });
      } finally {
        store.close();
      }
    } catch {
      // Claude hooks fail soft: never block the harness on the way out.
    }
    return;
  }

  // One branch for both harnesses: cursor-agent also runs the Stop hook out of
  // ~/.claude/settings.json, so the identity has to come from the payload rather
  // than from which command name was invoked.
  if (sub === 'claude-stop' || sub === 'cursor-stop') {
    try {
      const payload = await readJsonStdin();
      if (!payload) return;
      if (payload.stop_hook_active === true) return;

      const sessionId = typeof payload.session_id === 'string' ? payload.session_id.trim() : '';
      const transcriptPath =
        typeof payload.transcript_path === 'string' ? payload.transcript_path.trim() : '';
      // Cursor payloads carry no cwd — the workspace arrives as workspace_roots.
      const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
      const cwd = typeof payload.cwd === 'string' && payload.cwd.trim()
        ? payload.cwd.trim()
        : typeof roots[0] === 'string' ? roots[0].trim() : '';
      if (!sessionId || !transcriptPath || !cwd) return;

      const agent = typeof payload.cursor_version === 'string'
        ? { agentName: 'cursor', harness: 'cursor' }
        : undefined;

      const config = loadConfig();
      const store = new TimStore(getDbPath(config));
      try {
        // ensureHookSession re-reads the marker only when no session entry exists.
        // A bound session logs against project_ref; the drifted cwd is not consulted.
        const projectLabel = await resolveHookProject(store, sessionId, cwd);
        if (!projectLabel) return;

        const result = await runClaudeStop(
          store,
          {
            session_id: sessionId,
            transcript_path: transcriptPath,
            cwd,
            stop_hook_active: payload.stop_hook_active === true,
          },
          { cwd, agent },
        );
        // This hook is the only writer of exchanges for Claude Code, so it is also the
        // only place that learns a batch just filled. Without this the summarizer is
        // never spawned and every session-summary-root stays empty. The spawn is
        // detached and gated on pending >= batch_size, so most turns do nothing.
        if (result.logged) {
          await maybeSpawnSummarizer(store, cwd, { sessionId });
        }
        // Cursor's sessionEnd is the same signal Claude's SessionEnd carries, so
        // it gets the same checkpoint. It rides this command instead of a second
        // hook entry because the checkpoint has to run after the exchange it
        // summarizes — two entries on one event would race, and a checkpoint that
        // loses sees no exchanges and silently skips. Under `cursor-agent -p`
        // sessionEnd is also the only turn-end signal, which is why the exchange
        // is logged above before this runs.
        if (payload.hook_event_name === 'sessionEnd') {
          await runHarnessSessionEnd(
            store,
            { session_id: sessionId, cwd },
            { hooksConfig: config.hooks },
          );
        }
      } finally {
        store.close();
      }
    } catch {
      // Claude Stop hooks fail soft: never block the harness.
    }
    return;
  }

  if (sub === 'codex-notify') {
    try {
      const payload = parseCodexNotifyArgs(args);
      if (!payload) return;

      const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
      if (!cwd) return;

      const config = loadConfig();
      const store = new TimStore(getDbPath(config));
      try {
        // Same cwd drift as claude-stop: thread-id is the session id.
        const sessionId = typeof payload['thread-id'] === 'string' ? payload['thread-id'].trim() : '';
        const projectLabel = await resolveHookProject(store, sessionId, cwd);
        if (!projectLabel) return;

        const result = await runCodexNotify(store, payload, { cwd });
        // Same reason as claude-stop: this is the only writer of Codex exchanges,
        // so it is also the only place that learns a batch just filled.
        if (result.logged && sessionId) {
          await maybeSpawnSummarizer(store, cwd, { sessionId });
        }
      } finally {
        store.close();
      }
    } catch {
      // Codex notify fails soft: never block the harness.
    }
    return;
  }

  const { flags } = parseArgs(args.slice(1), {
    valueOptions: valueOptionsFor('hook', sub),
  });
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    switch (sub) {
      case 'session-start': {
        const sessionId = flags.session;
        const agentName = flags.agent ?? 'default';
        const cwd = flags.cwd ?? process.cwd();
        const harness = flags.harness ?? 'unknown';
        const projectId = flags.project;  // optional, auto-resolved from .tim-project
        const tool = flags.tool;
        const model = flags.model;
        const taskSummary = flags['task-summary'];

        if (!sessionId) {
          console.error('Usage: tim hook session-start --session <id> [--agent <name>] [--cwd <path>] [--harness <h>] [--project <label>] [--tool <name>] [--model <name>]');
          process.exit(1);
        }

        const result = await runSessionStart(store, {
          sessionId,
          agentName,
          cwd,
          harness,
          projectId,
          tool,
          model,
          taskSummary,
          hooksConfig: config.hooks,
        });

        console.log(JSON.stringify(result, null, 2));
        break;
      }

      case 'session-end': {
        const sessionId = flags.session;
        if (!sessionId) {
          console.error('Usage: tim hook session-end --session <id>');
          process.exit(1);
        }

        const summary = await runSessionEnd(store, sessionId, {
          hooksConfig: config.hooks,
          env: { TIM_CWD: process.cwd() },
        });

        console.log(JSON.stringify({ summary }, null, 2));
        break;
      }

      case 'log': {
        const sessionId = flags.session;
        const userText = flags.user || '';
        const agentText = flags.agent || '';
        if (!sessionId || !userText || !agentText) {
          console.error('Usage: tim hook log --session <id> --user <text> --agent <text>');
          process.exit(1);
        }
        const sessions = new SessionManager(store);
        const entries = await sessions.logExchange(sessionId, [
          { role: 'user', content: userText },
          { role: 'agent', content: agentText },
        ]);
        const cadence = await afterExchangeLogged(store, sessionId, flags.cwd || process.cwd());
        console.log(JSON.stringify({ count: entries.length, cadence }, null, 2));
        break;
      }

      default:
        console.error(`Unknown hook: ${sub ?? '(none)'}`);
        console.error('Usage: tim hook <session-start|session-end|log|prompt-submit|claude-session-start|agent-session-start|claude-session-end|claude-stop|cursor-stop|codex-notify> [options]');
        process.exit(1);
    }
  } finally {
    store.close();
  }
}

async function cmdRebalance(args: string[]) {
  const { flags } = parseArgs(args, { valueOptions: valueOptionsFor('rebalance') });
  const sessionId = flags.session;

  if (!sessionId) {
    console.error('Usage: tim rebalance --session <id>');
    process.exit(1);
  }

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const result = await rebalanceBatch(store, sessionId, {
      cwd: flags.cwd || process.cwd(),
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    store.close();
  }
}

async function cmdCheckpoint(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('checkpoint'),
  });

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const found = await lookupSession(store, flags.session?.trim() || undefined, process.cwd(), true);
    if (!found.ok) {
      console.error(`${found.message}\nUsage: tim checkpoint [--session <id>] [--handoff-note <text>]`);
      process.exitCode = 1;
      return;
    }
    const session = found.entry;
    const cwd =
      typeof session.metadata.cwd === 'string' && session.metadata.cwd.trim()
        ? session.metadata.cwd.trim()
        : process.cwd();
    const note = flags['handoff-note'];
    const summary = await runCheckpointWithSummarizerSpawn(store, found.id, cwd, { handoffNote: note });
    if (flags.json === 'true') {
      console.log(JSON.stringify({ summary }, null, 2));
      return;
    }
    const exchanges = typeof summary.metadata.count === 'number' ? summary.metadata.count : 0;
    console.log(checkpointConfirmation({
      sessionId: found.id, source: found.source, project: found.project, noteChars: note?.length ?? 0, exchanges,
    }));
  } finally {
    store.close();
  }
}

/** One line that says which session got the checkpoint, so nobody has to read JSON to know. */
export function checkpointConfirmation(c: {
  sessionId: string; source: string; project: string; noteChars: number; exchanges: number;
}): string {
  const note = c.noteChars > 0 ? `handoff note ${c.noteChars} chars` : 'no handoff note';
  return `Checkpoint saved · session ${c.sessionId} (from ${c.source}) · project ${c.project || 'unbound'} · ${note} · ${c.exchanges} exchanges`;
}

async function cmdExport(args: string[]) {
  const { flags, positional } = parseArgs(args, { valueOptions: valueOptionsFor('export') });
  const targetPath = positional[0];
  const format = flags.format === 'text' ? 'text' : 'hmem';

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    if (format === 'text') {
      const md = exportToMarkdown(store);
      process.stdout.write(md);
      return;
    }

    if (!targetPath) {
      console.error('Usage: tim export <path.hmem> [--format hmem|text]');
      process.exit(1);
    }

    const result = tim_export(store, targetPath, { format: 'hmem' });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    store.close();
  }
}

async function cmdImport(args: string[]) {
  const { flags, positional } = parseArgs(args);
  const sourcePath = positional[0];

  if (!sourcePath) {
    console.error(
      'Usage: tim import <path.hmem> [--dry-run] [--deduplicate] [--repair-flags] [--no-snapshot-check]',
    );
    process.exit(1);
  }

  if (
    requiresSnapshot(flags['repair-flags'] === 'true' ? 'repair-flags' : 'import', flags) &&
    flags['no-snapshot-check'] !== 'true'
  ) {
    console.error(
      'Refusing live import without snapshot acknowledgement. Run `tim snapshot` first or pass --no-snapshot-check.',
    );
    process.exit(1);
  }

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    if (flags['repair-flags'] === 'true') {
      const report = repairImportFlags(store, sourcePath, {
        dryRun: flags['dry-run'] === 'true',
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const report = tim_import(store, sourcePath, {
      dryRun: flags['dry-run'] === 'true',
      deduplicate: flags.deduplicate === 'true',
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    store.close();
  }
}

async function cmdMigrateTagsToTypes(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('migrate', 'tags-to-types'),
  });
  const dryRun = flags['dry-run'] === 'true';
  const sampleLimit = flags['sample-limit'] ? parseInt(flags['sample-limit'], 10) : 20;

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const report = await migrateTagsToTypes(store, { dryRun, sampleLimit });
    console.log(JSON.stringify(report, null, 2));
    if (dryRun) {
      console.error(
        `\n[tim] migrate tags-to-types — DRY RUN. ${report.migrated} entries would be migrated.`,
      );
    } else {
      console.error(
        `\n[tim] migrate tags-to-types — ${report.migrated} migrated, ${report.skipped} skipped, ${report.errors.length} errors.`,
      );
    }
  } finally {
    store.close();
  }
}

async function cmdMigrateProjectKind(args: string[]) {
  const { flags } = parseArgs(args);
  const dryRun = flags['dry-run'] === 'true';

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const report = repairProjectKind(store, { dryRun });
    console.log(JSON.stringify(report, null, 2));
    if (dryRun) {
      console.error(
        `\n[tim] migrate project-kind — DRY RUN. ${report.repaired} of ${report.matched} P-roots would be repaired.`,
      );
    } else {
      console.error(
        `\n[tim] migrate project-kind — ${report.repaired} of ${report.matched} P-roots repaired.`,
      );
    }
  } finally {
    store.close();
  }
}

async function cmdMigrateSystemTurn(args: string[]) {
  const { flags } = parseArgs(args);
  const dryRun = flags['dry-run'] === 'true';

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const report = await migrateSystemTurn(store, { dryRun });
    console.log(JSON.stringify(report, null, 2));
    if (dryRun) {
      console.error(
        `\n[tim] migrate system-turn — DRY RUN. ${report.flagged} exchange(s) would be flagged across ${report.byProject.length} project(s).`,
      );
    } else {
      console.error(
        `\n[tim] migrate system-turn — ${report.flagged} flagged, ${report.skippedAlreadyFlagged} already flagged, ${report.skippedNotHarness} not harness-only.`,
      );
      for (const row of report.byProject) {
        console.error(`  ${row.label}: ${row.flagged}`);
      }
    }
  } finally {
    store.close();
  }
}

async function cmdMigrateRetireDeprecatedTags(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('migrate', 'retire-deprecated-tags'),
  });
  const dryRun = flags['dry-run'] === 'true';
  const sampleLimit = flags['sample-limit'] ? parseInt(flags['sample-limit'], 10) : 20;

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const report = await migrateRetireDeprecatedTags(store, { dryRun, sampleLimit });
    console.log(JSON.stringify(report, null, 2));
    if (dryRun) {
      console.error(
        `\n[tim] migrate retire-deprecated-tags — DRY RUN. ${report.migrated} entries would be cleaned.`,
      );
    } else {
      console.error(
        `\n[tim] migrate retire-deprecated-tags — ${report.migrated} cleaned, ${report.skipped} skipped, ${report.errors.length} errors.`,
      );
    }
  } finally {
    store.close();
  }
}

async function cmdReapCheckpoints() {
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const checkpointsReaped = await new SessionManager(store).reapCoveredCheckpoints();
    console.log(JSON.stringify({ checkpointsReaped }, null, 2));
    console.error(
      `\n[tim] reap-checkpoints — ${checkpointsReaped} checkpoint(s) reaped.`,
    );
  } finally {
    store.close();
  }
}

async function cmdRootEntries(args: string[]) {
  const { flags } = parseArgs(args, {
    valueOptions: valueOptionsFor('root-entries'),
  });
  const type = flags.type;
  const tag = flags.tag;

  // Backward-compat: --tag '#rule' still works (Phase 0 keeps the alias
  // for hooks and external scripts). When --tag is the only filter, log
  // a deprecation warning and route to the type-based query path.
  let resolvedType: string | undefined;
  let resolvedTag: string | undefined;
  if (type) {
    resolvedType = type;
    if (tag) {
      // Both flags → type wins, warn about the conflict.
      console.error(
        `[tim] root-entries: --type and --tag both passed; --type (${type}) takes precedence.`,
      );
    }
  } else if (tag) {
    const normalized = normalizeLegacyTypeTag(tag);
    if (normalized) {
      console.error(
        `[tim] root-entries: --tag '${tag}' is deprecated; use --type ${normalized} instead.`,
      );
      resolvedType = normalized;
    } else {
      // Not a known type tag → fall back to legacy JSON-LIKE matching
      // so external scripts that pass arbitrary tags keep working.
      console.error(
        `[tim] root-entries: --tag '${tag}' is deprecated and not a known metadata type. ` +
          `Falling back to legacy tag-LIKE match.`,
      );
      resolvedTag = tag;
    }
  }

  const config = loadConfig();
  const store = new TimStore(getDbPath(config));

  try {
    const entries = store.getRootLevelEntries({ type: resolvedType, tag: resolvedTag });
    if (flags.format === 'json') {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (flags.format === 'content') {
      for (const entry of entries) {
        // Emit full content block for each entry (title + body)
        const fullText = entry.content ? `${entry.title}\n${entry.content}` : entry.title;
        process.stdout.write(fullText.trimEnd() + '\n\n');
      }
      return;
    }
    // Default: JSON
    console.log(JSON.stringify(entries, null, 2));
  } finally {
    store.close();
  }
}

async function cmdReleaseCheck(args: string[]) {
  const { flags } = parseArgs(args, { valueOptions: valueOptionsFor('release-check') });
  const summary = await runReleaseCheck({
    beta: flags.beta === 'true',
    skipTests: flags['skip-tests'] === 'true',
  });

  if (flags.json === 'true') {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`Release check: ${summary.status}`);
    if (summary.blockers.length) {
      for (const blocker of summary.blockers) {
        console.log(`- ${blocker}`);
      }
    }
    for (const result of summary.results) {
      console.log(`${result.ok ? '✓' : '✗'} ${result.id}: ${result.detail}`);
    }
  }

  if (summary.status === 'BLOCKER') {
    process.exit(1);
  }
}

async function cmdMigrateSchema() {
  const config = loadConfig();
  const dbPath = getDbPath(config);
  assertWorkerMayMigrateSchema(dbPath);
  const store = new TimStore(dbPath, { allowMigrations: true });
  const result = store.lastMigration;
  if (!result) {
    console.log(`Schema already at v${getCurrentVersion()}. Nothing to migrate.`);
  } else {
    const n = result.applied.length;
    const noun = n === 1 ? 'migration' : 'migrations';
    console.log(`Migrated schema v${result.from} → v${result.to} (${n} ${noun}).`);
    console.log(`Backup: ${result.backupPath ?? '(none)'}`);
  }
  store.close();
}

function projectFlagValues(args: string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '--project') {
      const next = args[i + 1];
      if (next === undefined) throw new MissingOptionValueError('project');
      values.push(next);
      i++;
      continue;
    }
    if (arg.startsWith('--project=')) values.push(arg.slice('--project='.length));
  }
  return values.flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean);
}

async function cmdSessionsReap(args: string[]) {
  const { flags } = parseArgs(args, { valueOptions: valueOptionsFor('sessions', 'reap') });
  const dryRun = flags['dry-run'] === 'true';
  const config = loadConfig();
  const store = new TimStore(getDbPath(config));
  const currentSessionId = resolveActiveSessionId({ cwd: process.cwd() });

  try {
    if (flags.ids) {
      if (!fs.existsSync(flags.ids)) {
        console.error(`No such file: ${flags.ids}`);
        process.exit(1);
      }
      const ids = fs.readFileSync(flags.ids, 'utf8').split(/\r?\n/);
      const result = await reapSessionsById(store, ids, { currentSessionId, dryRun });
      const verb = dryRun ? 'would reap' : 'reaped';
      for (const row of result.reaped) {
        console.log(`${verb} ${row.sessionId} children=${row.childCount}`);
      }
      for (const row of result.refused) {
        const why = row.reason === 'running' ? 'running session' : 'not a session';
        console.log(`refused ${row.sessionId} children=${row.childCount} ${why}`);
      }
      for (const id of result.missing) {
        console.log(`missing ${id}`);
      }
      return;
    }

    const projectIds = projectFlagValues(args);
    const result = await reapEmptySessions(store, {
      ...(projectIds.length > 0 ? { projectIds } : {}),
      currentSessionId,
      dryRun,
    });
    const verb = dryRun ? 'would reap' : 'reaped';
    for (const row of result.reaped) {
      console.log(`${verb} ${row.sessionId} children=${row.childCount} project=${row.projectId}`);
    }
    for (const row of result.suspicious) {
      console.log(`suspicious ${row.sessionId} project=${row.projectId} empty interior batch`);
    }
    if (result.reaped.length === 0 && result.suspicious.length === 0) {
      console.log(`${verb} 0`);
    }
  } finally {
    store.close();
  }
}

async function main() {
  const cmd = process.argv[2] || 'init';
  const rest = process.argv.slice(3);

  if (hasHelpFlag(rest, cmd, rest[0])) {
    printCommandHelp(cmd, rest[0]);
    return;
  }

  // Every command but the one that repairs it.
  if (cmd !== 'restore') exitOnDamagedDb();

  switch (cmd) {
    case 'init':
      await cmdInit();
      break;
    case 'doctor':
      await cmdDoctor(rest);
      break;
    case 'stats':
      await cmdStats();
      break;
    case 'resolve-project':
      await cmdResolveProject(rest);
      break;
    case 'resolve-session':
      await cmdResolveSession(rest);
      break;
    case 'bind-project':
      await cmdBindProject(rest);
      break;
    case 'new-project':
      await cmdNewProject(rest);
      break;
    case 'project':
      await cmdProject(rest);
      break;
    case 'record-commit':
      await cmdRecordCommit(rest);
      break;
    case 'hook':
      await cmdHook(rest);
      break;
    case 'checkpoint':
      await cmdCheckpoint(rest);
      break;
    case 'rebalance':
      await cmdRebalance(rest);
      break;
    case 'statusline': {
      const { flags } = parseArgs(rest, {
        valueOptions: valueOptionsFor('statusline'),
      });
      await runStatusline({ cwd: flags.cwd, sessionId: flags.session });
      break;
    }
    case 'export':
      await cmdExport(rest);
      break;
    case 'import':
      await cmdImport(rest);
      break;
    case 'migrate-from-hmem':
      await cmdMigrateFromHmem(rest);
      break;
    case 'migrate-schema':
      await cmdMigrateSchema();
      break;
    case 'migrate': {
      // Subcommand dispatch: `tim migrate <sub> [args...]`
      const sub = rest[0];
      if (sub === 'tags-to-types') {
        await cmdMigrateTagsToTypes(rest.slice(1));
      } else if (sub === 'project-kind') {
        await cmdMigrateProjectKind(rest.slice(1));
      } else if (sub === 'retire-deprecated-tags') {
        await cmdMigrateRetireDeprecatedTags(rest.slice(1));
      } else if (sub === 'system-turn') {
        await cmdMigrateSystemTurn(rest.slice(1));
      } else {
        console.error(
          `Usage: tim migrate <subcommand>\n` +
            `  tags-to-types           Convert legacy #rule / #human tags to metadata.type [--dry-run] [--sample-limit N]\n` +
            `  project-kind            Backfill metadata.kind=project on imported P-prefix roots [--dry-run]\n` +
            `  retire-deprecated-tags  Strip every deprecated tag (structural, status, priority) from existing rows [--dry-run]\n` +
            `  system-turn             Flag legacy harness-only user exchanges with metadata.system_turn [--dry-run]`,
        );
        process.exit(1);
      }
      break;
    }
    case 'reap-checkpoints':
      await cmdReapCheckpoints();
      break;
    case 'snapshot':
      await cmdSnapshot(rest);
      break;
    case 'restore':
      await cmdRestore(rest);
      break;
    case 'compact-error-log':
      await cmdCompactErrorLog(rest);
      break;
    case 'release-check':
      await cmdReleaseCheck(rest);
      break;
    case 'setup-agent':
      await cmdSetupAgent(rest);
      break;
    case 'sync': {
      const sub = rest[0];
      await cmdSync(sub, rest.slice(1));
      break;
    }
    case 'root-entries':
      await cmdRootEntries(rest);
      break;
    case 'consolidate':
      await cmdConsolidate(rest);
      break;
    case 'secret':
      await cmdSecret(rest);
      break;
    case 'open-work':
      await cmdOpenWork(rest);
      break;
    case 'read':
      await cmdRead(rest);
      break;
    case 'viewer':
      await cmdViewer(rest);
      break;
    case 'sessions': {
      const sub = rest[0];
      if (sub === 'reap') {
        await cmdSessionsReap(rest.slice(1));
      } else {
        console.error('Usage: tim sessions reap [--dry-run] [--project <P00XX>] [--ids <file>]');
        process.exit(1);
      }
      break;
    }
    case 'user': {
      const sub = rest[0];
      if (sub === 'init') await cmdUserInit();
      else if (sub === 'profile') await cmdUserProfile();
      else {
        console.error('Usage: tim user <init|profile>');
        process.exit(1);
      }
      break;
    }
    case 'update-skills':
      await cmdUpdateSkills();
      break;
    case '--version':
    case '-v':
      console.log(`tim v${JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version}`);
      break;
    case '--help':
    case '-h':
      printRootHelp();
      break;
    default:
      console.log(`Unknown command: ${cmd}\nRun 'tim --help' for usage.`);
      process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
