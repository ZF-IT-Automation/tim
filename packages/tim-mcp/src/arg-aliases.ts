import { z, ZodError } from 'zod';

/**
 * Parameter names callers actually guessed, mapped to the name the schema wants.
 *
 * Every entry here comes from a row in the error log — a real call that was lost
 * because a neighbouring tool spells the same argument differently. This is not a
 * place for imagined synonyms: add an alias when a caller has already paid for it.
 *
 * Keyed per tool on purpose. A global rename table would break parameters that are
 * deliberately named differently across tools (`tim_read.include_body` is snake_case
 * because it always has been).
 */
const TOOL_ALIASES: Record<string, Record<string, string>> = {
  tim_load_project: { project: 'label', projectId: 'label' },
  tim_read: { parentLabel: 'project', sectionTitle: 'section' },
  tim_search: { project: 'root', projectId: 'root' },
};

/**
 * Rewrite known alias keys to their canonical names. The canonical key always wins:
 * if a caller passes both with different values, the alias is left alone rather than
 * overwriting real input, and the unknown-parameter check then refuses the call.
 * Returns the original object untouched when there is nothing to rename.
 */
export function applyArgAliases(tool: string, args: unknown): unknown {
  const aliases = TOOL_ALIASES[tool];
  if (!aliases || args === null || typeof args !== 'object' || Array.isArray(args)) return args;

  const src = args as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const [from, to] of Object.entries(aliases)) {
    if (from in src && (!(to in src) || src[from] === src[to])) {
      out ??= { ...src };
      out[to] = out[from];
      delete out[from];
    }
  }
  return out ?? args;
}

/**
 * Turn a Zod missing-parameter failure into a message that names the parameter the tool
 * wants and the ones the caller actually sent, instead of dumping the raw issue
 * array. Returns null for anything else, so the caller falls back to error.message.
 */
export function explainMissingParams(
  tool: string,
  error: unknown,
  args: unknown,
  validKeys: string[],
): string | null {
  if (!(error instanceof ZodError)) return null;

  // Zod reports a missing parameter as a failed type check on its path (a failed
  // value check for an enum) and does not say what it found there, so "missing"
  // is read off the arguments: nothing at that path.
  const sent = (path: PropertyKey[]) => path.reduce<any>((v, k) => v?.[k], args);
  const missing = error.issues
    .filter(i => (i.code === 'invalid_type' || i.code === 'invalid_value')
      && i.path.length > 0 && sent(i.path) === undefined)
    .map(i => String(i.path[0]));
  if (missing.length === 0) return null;

  const unique = [...new Set(missing)];
  const passed = args && typeof args === 'object' && !Array.isArray(args)
    ? Object.keys(args as Record<string, unknown>)
    : [];

  // A caller who sent a directory instead of a name wanted marker resolution.
  // Naming the file is cheaper than teaching every tool to walk the tree.
  const sentCwd = tool === 'tim_load_project' && unique.includes('label') && passed.includes('cwd');

  return [
    `${tool}: missing required parameter${unique.length > 1 ? 's' : ''} ${unique.map(k => `'${k}'`).join(', ')}.`,
    passed.length > 0 ? ` Received: ${passed.join(', ')}.` : ' Received no arguments.',
    ` Valid parameters: ${validKeys.join(', ')}.`,
    sentCwd
      ? " 'label' takes a label (P0063), an alias, or the project name (TIM) — a directory is not one." +
        ' To go from a directory to a project, read the nearest .tim-project file walking up from it' +
        ' and pass the label it names.'
      : '',
  ].join('');
}

/** Entry fields callers pass at the top level although they live in metadata. */
const METADATA_HINTS: Record<string, string> = {
  status: 'metadata.task.status, for a bug metadata.bug.status, e.g. metadata: {"task": {"status": "done"}}',
  priority: 'metadata.task.priority, e.g. metadata: {"task": {"priority": "high"}}',
};
const ENTRY_WRITES = new Set(['tim_write', 'tim_write_many', 'tim_update']);

interface UnknownParam {
  key: string;
  /** Where the closed object sits: '' for the arguments themselves, else e.g. 'entries[]'. */
  parent: string;
  valid: string[];
}

/** Walks closed objects only: a record such as metadata is free-form and never reported. */
function findUnknownParams(schema: unknown, value: unknown, at = ''): UnknownParam[] {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    return findUnknownParams(schema.unwrap(), value, at);
  }
  if (schema instanceof z.ZodArray) {
    return Array.isArray(value) ? value.flatMap(v => findUnknownParams(schema.element, v, `${at}[]`)) : [];
  }
  if (!(schema instanceof z.ZodObject) || !value || typeof value !== 'object' || Array.isArray(value)) return [];
  const shape = schema.shape as Record<string, unknown>;
  return Object.entries(value).flatMap(([key, v]) => {
    if (Object.hasOwn(shape, key)) return findUnknownParams(shape[key], v, at ? `${at}.${key}` : key);
    // _meta is the protocol's own field; some hosts put it next to the arguments.
    return key === '_meta' ? [] : [{ key, parent: at, valid: Object.keys(shape) }];
  });
}

/**
 * Zod drops keys a schema does not have, so a misspelt parameter used to end in a
 * success that did something else, or nothing. Returns the refusal for such a call,
 * or null when every parameter is known. Runs after applyArgAliases.
 */
export function explainUnknownParams(
  tool: string,
  schema: z.ZodObject<z.ZodRawShape>,
  args: unknown,
): string | null {
  const unknown = findUnknownParams(schema, args);
  if (unknown.length === 0) return null;

  const names = [...new Set(unknown.map(u => `'${u.parent ? `${u.parent}.` : ''}${u.key}'`))];
  const label = `nknown parameter${names.length > 1 ? 's' : ''} ${names.join(', ')}.`;
  const hints = ENTRY_WRITES.has(tool)
    ? [...new Set(unknown.map(u => u.key))]
      .filter(k => Object.hasOwn(METADATA_HINTS, k))
      .map(k => ` '${k}' belongs in ${METADATA_HINTS[k]}.`)
      .join('')
    : '';

  // A misspelt required parameter is missing as well; that message already lists the valid names.
  if (unknown.every(u => u.parent === '')) {
    const missing = explainMissingParams(tool, schema.safeParse(args).error, args, Object.keys(schema.shape));
    if (missing) return `${missing} U${label}${hints} Nothing was done.`;
  }

  const valid = [...new Map(unknown.map(u => [u.parent, u.valid]))]
    .map(([parent, keys]) => ` Valid parameters${parent ? ` in ${parent}` : ''}: ${keys.join(', ') || 'none'}.`)
    .join('');
  return `${tool}: u${label}${valid}${hints} Nothing was done.`;
}
