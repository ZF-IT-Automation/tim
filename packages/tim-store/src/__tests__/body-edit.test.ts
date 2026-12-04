import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyBodyEdit } from 'tim-core';
import { TimStore } from '../store.js';

describe('applyBodyEdit', () => {
  it('replaces in order, then appends after a blank line', () => {
    expect(applyBodyEdit('a b c', { replace: [{ old: 'b', new: 'B' }, { old: 'B c', new: 'C' }], append: ' d ' }))
      .toBe('a C\n\nd');
  });

  it('takes $ in the new text literally', () => {
    expect(applyBodyEdit('price: x', { replace: [{ old: 'x', new: '$& $1 €' }] })).toBe('price: $& $1 €');
  });

  it('names the failing passage and the match count', () => {
    expect(() => applyBodyEdit('aa', { replace: [{ old: 'a', new: 'b' }] })).toThrow('occurs 2 times');
    expect(() => applyBodyEdit('x', { replace: [{ old: 'ok', new: 'b' }, { old: 'y', new: 'z' }] }))
      .toThrow('replace[0].old not found');
  });
});

describe('TimStore body edits across two connections', () => {
  let dir: string;
  let a: TimStore;
  let b: TimStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-body-edit-'));
    a = new TimStore(path.join(dir, 'tim.db'));
    b = new TimStore(path.join(dir, 'tim.db'));
  });

  afterEach(() => {
    a.close();
    b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('two sessions appending to one entry keep both follow-ups', async () => {
    const entry = await a.write('Log line one', { title: 'Day log' });
    await a.update(entry.id, {}, { bodyEdit: { append: 'from session A' } });
    await b.update(entry.id, {}, { bodyEdit: { append: 'from session B' } });
    await a.update(entry.id, {}, { bodyEdit: { replace: [{ old: 'line one', new: 'line 1' }] } });
    expect((await b.read(entry.id))!.content).toBe('Log line 1\n\nfrom session A\n\nfrom session B');
  });

  it('refuses content and a body edit together', async () => {
    const entry = await a.write('x', { title: 't' });
    await expect(a.update(entry.id, { content: 'y' }, { bodyEdit: { append: 'z' } })).rejects.toThrow('not both');
  });
});
