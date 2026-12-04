/**
 * A partial edit of an entry body: replace passages, then append. Applied by the store
 * inside the write transaction, so two sessions editing one entry cannot lose each
 * other's change the way read → merge → whole-body update can.
 */
export interface BodyEdit {
  /** Each `old` must occur exactly once in the body at the time it is applied (in order). */
  replace?: Array<{ old: string; new: string }>;
  /** Added after the body, separated by a blank line. */
  append?: string;
}

export class BodyEditError extends Error {}

export function applyBodyEdit(body: string, edit: BodyEdit): string {
  let out = body;
  for (const [n, { old, new: next }] of (edit.replace ?? []).entries()) {
    const which = (edit.replace?.length ?? 0) > 1 ? `replace[${n}].old` : 'replace.old';
    if (!old) throw new BodyEditError(`${which} is empty`);
    const count = out.split(old).length - 1;
    if (count === 0) {
      throw new BodyEditError(`${which} not found in the body — tim_read it (include_body) and copy the passage exactly`);
    }
    if (count > 1) {
      throw new BodyEditError(`${which} occurs ${count} times — add surrounding text so it matches once`);
    }
    out = out.replace(old, () => next);
  }
  const added = edit.append?.trim();
  if (added) out = out.trim() ? `${out.trimEnd()}\n\n${added}` : added;
  return out;
}
