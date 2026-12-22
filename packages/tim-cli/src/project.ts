import {
  TimStore,
  listRelatedProjects,
  relateProjects,
  unrelateProjects,
  setProjectDescription,
  getProjectInterfaces,
  setProjectInterfaces,
  formatRelatedProjectLine,
  projectDisplayNameFromEntry,
} from 'tim-store';
import { findMarker, findMarkerOptionsFromEnv } from 'tim-hooks';
import { getDbPath } from './db-path.js';
import * as fs from 'node:fs';

/**
 * Older reads printed `<id> · P0073 team-up` on stdout, and dump → edit → --set stored it in
 * the body (P0073 carried it three times). Leading copies of that line are not content.
 */
export function stripDumpHeader(text: string, entryId: string | undefined): string {
  if (!entryId) return text;
  const lines = text.split('\n');
  while (lines.length > 0 && lines[0]!.startsWith(`${entryId} · `)) lines.shift();
  return lines.join('\n');
}

const USAGE =
  'Usage: tim project <relate|unrelate|related|describe|interfaces> ...\n' +
  '  tim project relate [<A>] <B>        link two projects (A defaults to this directory\'s project)\n' +
  '  tim project unrelate [<A>] <B>\n' +
  '  tim project related [<A>]\n' +
  '  tim project describe [<P>] "<text>"  1–3 sentences: what the project IS\n' +
  '  tim project interfaces [<P>]                   print the body (header with the id on stderr)\n' +
  '  tim project interfaces [<P>] --set-file <f|->  replace it from a file or stdin (--set "<text>" also works)\n' +
  '    One fact: tim_update({id, replace:[{old,new}]}) or append — no full rewrite needed.\n' +
  'A project is a label (P0054), an alias or a name ("shop-api", "shop api").';

class ProjectArgError extends Error {}

/** Label + readable name for any query the user could have typed. */
async function resolve(store: TimStore, query: string): Promise<{ label: string; name: string }> {
  const r = await store.resolveProjectLabel(query);
  if (r.status === 'found') {
    const entry = await store.requireProject(r.label);
    return { label: r.label, name: projectDisplayNameFromEntry(entry) };
  }
  const all = await store.listProjects();
  const named = (labels: string[]) => labels
    .map(l => `  ${l} ${all.find(p => p.label === l)?.title.split('|')[0]!.trim() ?? ''}`)
    .join('\n');
  if (r.status === 'ambiguous') {
    throw new ProjectArgError(`"${query}" matches several projects — pass the label:\n${named(r.labels)}`);
  }
  throw new ProjectArgError(`No project matches "${query}". Known projects:\n${named(all.map(p => p.label).sort())}`);
}

/** The project this directory is bound to (.tim-project), for the omitted first argument. */
function currentProject(): string {
  const found = findMarker(process.cwd(), { ...(findMarkerOptionsFromEnv() ?? {}), walkUp: true });
  if (!found) {
    throw new ProjectArgError('No project given and this directory has no .tim-project marker — name the project.');
  }
  return found.marker.project;
}

const show = (p: { label: string; name: string }) => `${p.label} ${p.name}`;

export async function cmdProject(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  if (!sub || sub === 'help' || sub === '--help') {
    console.error(USAGE);
    return;
  }

  const store = new TimStore(getDbPath());
  try {
    switch (sub) {
      case 'relate':
      case 'unrelate': {
        if (rest.length < 1 || rest.length > 2) throw new ProjectArgError(USAGE);
        const [qa, qb] = rest.length === 2 ? rest : [currentProject(), rest[0]!];
        const a = await resolve(store, qa!);
        const b = await resolve(store, qb!);
        if (sub === 'relate') {
          const result = await relateProjects(store, a.label, b.label);
          console.log(
            result === 'noop-self' ? `No change: ${show(a)} is the same project on both sides`
              : result === 'noop-exists' ? `Already related: ${show(a)} ↔ ${show(b)}`
                : `Related ${show(a)} ↔ ${show(b)}`,
          );
        } else {
          const removed = await unrelateProjects(store, a.label, b.label);
          console.log(removed
            ? `Unrelated ${show(a)} ↔ ${show(b)}`
            : `No related edge between ${show(a)} and ${show(b)}`);
        }
        break;
      }
      case 'related': {
        const a = await resolve(store, rest[0] ?? currentProject());
        const neighbours = await listRelatedProjects(store, a.label);
        if (neighbours.length === 0) console.log(`No related projects for ${show(a)}`);
        for (const n of neighbours) console.log(formatRelatedProjectLine(n));
        break;
      }
      case 'describe': {
        if (rest.length === 0) throw new ProjectArgError(USAGE);
        // Two or more args: the first is the project when it names one;
        // otherwise everything is the text for this directory's project.
        let target: { label: string; name: string } | null = null;
        let words = rest;
        if (rest.length >= 2) {
          // A first argument shaped like a label is a project, never text: a mistyped
          // label must not land, with the text, in this directory's project.
          // ponytail: a mistyped name still counts as text; require quoting if that bites.
          target = await resolve(store, rest[0]!).catch(err => {
            if (/^P\d{4}$/i.test(rest[0]!)) throw err;
            return null;
          });
          if (target) words = rest.slice(1);
        }
        target ??= await resolve(store, currentProject());
        const text = words.join(' ').trim();
        if (!text) throw new ProjectArgError(USAGE);
        await setProjectDescription(store, target.label, text);
        console.log(`Description set for ${show(target)}`);
        break;
      }
      case 'interfaces': {
        const flagAt = rest.findIndex(a => a === '--set' || a === '--set-file');
        const head = flagAt === -1 ? rest : rest.slice(0, flagAt);
        if (head.length > 1) throw new ProjectArgError(USAGE);
        const target = await resolve(store, head[0] ?? currentProject());
        const existing = await getProjectInterfaces(store, target.label);
        if (flagAt === -1) {
          if (!existing) {
            // stderr, like the header below: stdout redirected to a file must not hold this hint.
            console.error(`No interfaces recorded for ${show(target)} — tim project interfaces ${target.label} --set-file <file>`);
          } else {
            // Header on stderr: stdout is the body alone, so a dump can be edited and set back.
            console.error(`${existing.id} · ${show(target)} · edit one fact: tim_update({id:"${existing.id}", replace:[{old,new}]})`);
            console.log(existing.content);
          }
          break;
        }
        const arg = rest.slice(flagAt + 1);
        const raw = rest[flagAt] === '--set-file'
          ? (arg.length === 1 ? fs.readFileSync(arg[0] === '-' ? 0 : arg[0]!, 'utf8') : null)
          : arg.join(' ');
        if (raw === null) throw new ProjectArgError(USAGE);
        const text = stripDumpHeader(raw, existing?.id).trim();
        if (!text) throw new ProjectArgError(USAGE);
        const entry = await setProjectInterfaces(store, target.label, text);
        console.log(`Interfaces set for ${show(target)}: ${entry.id} (${text.length} chars)`);
        break;
      }
      default:
        throw new ProjectArgError(USAGE);
    }
  } catch (err) {
    if (!(err instanceof ProjectArgError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    store.close();
  }
}
