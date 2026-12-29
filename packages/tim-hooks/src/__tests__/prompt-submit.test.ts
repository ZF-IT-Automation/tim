import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TimStore, ensureProjectSchema, getProjectInterfaces, setProjectInterfaces } from 'tim-store';
import * as timCore from 'tim-core';
import { recallUnits, runPromptSubmit } from '../prompt-submit.js';

const LIVE_TASK_NOTIFICATION =
  '<task-notification><status>completed</status></task-notification>';

describe('runPromptSubmit', () => {
  let dir: string;
  let store: TimStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-prompt-submit-'));
    store = new TimStore(path.join(dir, 'test.db'));
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('injects top retrieval hits as TIM erinnert lines', async () => {
    const lesson = await store.write('SQLite WAL mode pitfalls\nAlways enable WAL.', {
      tags: ['#sqlite', '#db'],
      metadata: { kind: 'lesson' },
    });

    vi.spyOn(store, 'search').mockResolvedValue([lesson]);

    const result = await runPromptSubmit(store, { prompt: 'sqlite WAL database' });
    expect(result).not.toBeNull();
    expect(result!.lines.some(l => l.startsWith('TIM erinnert ('))).toBe(true);
    expect(result!.context).toMatch(/sqlite|WAL/i);
  });

  it('appends guard warnings for action-like prompts', async () => {
    await store.write('rmapi upload failed\nToken expired.', {
      tags: ['#error', '#rmapi'],
      metadata: { kind: 'error' },
    });

    vi.spyOn(store, 'search').mockResolvedValue([]);
    vi.spyOn(store, 'searchFailures').mockResolvedValue([
      {
        id: 'E0001',
        title: 'rmapi upload failed',
        content: 'Token expired.',
        parentId: null,
        contentType: 'text',
        depth: 1,
        confidence: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        accessedAt: new Date().toISOString(),
        decayRate: 0,
        visibility: 1,
        tags: ['#error'],
        irrelevant: false,
        favorite: false,
        tombstonedAt: null,
        metadata: { kind: 'error' },
      },
    ]);

    const result = await runPromptSubmit(store, { prompt: 'upload PDF via rmapi now' });
    expect(result).not.toBeNull();
    expect(result!.lines.some(l => l.includes('TIM guard'))).toBe(true);
    expect(result!.context).toMatch(/E0001/);
  });

  describe('guard lookup', () => {
    it.each([
      'Pushe den Branch bitte',
      'Deploye das auf Strato',
      'Installiere hmem-sync neu',
      'Lösche die alten Clones',
      'Committe das',
      'Starte den Server neu',
      'push it',
    ])('takes the guard path for "%s"', async prompt => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      const guard = vi.spyOn(store, 'searchFailures').mockResolvedValue([]);
      await runPromptSubmit(store, { prompt, projectLabel: 'P0001' });
      expect(guard).toHaveBeenCalledWith(prompt, expect.objectContaining({ projectLabel: 'P0001' }));
    });

    it.each([
      'Wie funktioniert das Deployment?',
      'Der Start war holprig',
      'Ich habe gestern gepusht',
    ])('skips the guard path for prose "%s"', async prompt => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      const guard = vi.spyOn(store, 'searchFailures').mockResolvedValue([]);
      await runPromptSubmit(store, { prompt });
      expect(guard).not.toHaveBeenCalled();
    });

    it('surfaces learnings from other and archived projects for a matching action only', async () => {
      await store.write('Home', { metadata: { kind: 'project', label: 'P0001' } });
      const other = await store.write('Other', { metadata: { kind: 'project', label: 'P0002' } });
      const archived = await store.write('Old', {
        metadata: { kind: 'project', label: 'P0072', status: 'archived' },
      });
      const fromOther = await store.write(
        'Strato deploy needs daemon-reload\nsystemd keeps the old unit otherwise.',
        { parentId: other.id, metadata: { kind: 'learning' } },
      );
      const fromArchived = await store.write(
        'Strato deploy: free disk first\nBuild cache fills the volume.',
        { parentId: archived.id, metadata: { kind: 'learning' } },
      );
      const guardLines = async (prompt: string) =>
        ((await runPromptSubmit(store, { prompt, projectLabel: 'P0001' }))?.lines ?? [])
          .filter(l => l.startsWith('TIM guard'));

      const lines = await guardLines('Deploye das auf Strato');
      expect(lines.some(l => l.includes(fromOther.id))).toBe(true);
      expect(lines.some(l => l.includes(fromArchived.id))).toBe(true);
      // Sharing only the verb, or no action at all, adds nothing.
      expect(await guardLines('Deploye das Frontend')).toEqual([]);
      expect(await guardLines('Wie ist das Wetter auf Strato?')).toEqual([]);
    });
  });

  it('returns null on timeout skip', async () => {
    vi.spyOn(store, 'search').mockImplementation(() => new Promise(() => {}));

    const result = await runPromptSubmit(store, {
      prompt: 'slow query test',
      timeoutMs: 50,
    });
    expect(result).toBeNull();
  });

  it('filters harness hits before applying top-K (m6)', async () => {
    const harnessHits = await Promise.all(
      Array.from({ length: 3 }, (_, i) => store.write(`harness ${i}`, {
        metadata: { kind: 'exchange', role: 'user', system_turn: true },
        content: '<task-notification>background task completed output</task-notification>',
      })),
    );
    const lesson = await store.write('Real match\nWorker output paths documented.', {
      tags: ['#worker'],
      metadata: { kind: 'lesson' },
    });
    const searchSpy = vi.spyOn(store, 'search').mockResolvedValue([...harnessHits, lesson]);

    const result = await runPromptSubmit(store, {
      prompt: 'background task completed output paths',
    });
    expect(searchSpy).toHaveBeenCalledWith(expect.objectContaining({ topK: 12 }));
    expect(result).not.toBeNull();
    expect(result!.lines.some(l => l.includes('Real match'))).toBe(true);
    expect(result!.lines.length).toBeLessThanOrEqual(3);
  });

  it('skips harness-only prompts and flagged exchange hits', async () => {
    const harness = await store.write(LIVE_TASK_NOTIFICATION, {
      metadata: { kind: 'exchange', role: 'user', system_turn: true },
    });
    const lesson = await store.write('SQLite tips\nEnable WAL.', {
      tags: ['#sqlite'],
      metadata: { kind: 'lesson' },
    });

    vi.spyOn(store, 'search').mockResolvedValue([harness, lesson]);

    const harnessOnly = await runPromptSubmit(store, {
      prompt: '<task-notification><status>done</status></task-notification>',
    });
    expect(harnessOnly).toBeNull();

    const result = await runPromptSubmit(store, { prompt: 'sqlite WAL tuning' });
    expect(result).not.toBeNull();
    expect(result!.lines.some(l => /TIM erinnert \(\d{4}-\d{2}-\d{2}\): SQLite tips/.test(l))).toBe(true);
    expect(result!.lines.some(l => l.includes('task-notification'))).toBe(false);
  });

  it('keeps transcript turns out of recall and drops duplicate lines', async () => {
    await store.write('Ja, mach mal. Nodes per SQL weghauen, PDCA loop.', {
      metadata: { kind: 'exchange', role: 'user' },
    });
    await store.write('Session checkpoint\nTopics: PDCA loop', { metadata: { kind: 'checkpoint' } });
    await store.write('PDCA loop rules\nEach loop iteration rescored.', { metadata: { kind: 'decision' } });

    const result = await runPromptSubmit(store, { prompt: 'Wir sind in einem PDCA loop', timeoutMs: 5000 });
    expect(result!.lines).toHaveLength(1);
    expect(result!.lines[0]).toContain('PDCA loop rules');

    const rule = (await store.search({ query: 'PDCA', topK: 5 })).find(e => e.title.startsWith('PDCA loop rules'))!;
    vi.spyOn(store, 'search').mockResolvedValue([rule, rule]);
    expect((await runPromptSubmit(store, { prompt: 'PDCA loop' }))!.lines).toHaveLength(1);
  });

  it('keeps session summaries out of recall: their open items are a past session state', async () => {
    await store.write('Batch 1\n- Offen: Branch feat/x nicht gepusht, Push-Frage an User gestellt.', {
      metadata: { kind: 'batch-summary' },
    });
    await store.write('Summary\n- Open: branch feat/x not pushed; merge needs approval.', {
      metadata: { kind: 'session-summary-root' },
    });
    await store.write('Push policy\nPush to origin only after the user approves the branch.', {
      metadata: { kind: 'decision' },
    });

    const result = await runPromptSubmit(store, { prompt: 'push branch', timeoutMs: 5000 });
    expect(result!.lines).toHaveLength(1);
    expect(result!.lines[0]).toContain('Push policy');
  });

  it('returns null when disabled via config', async () => {
    vi.spyOn(await import('tim-core'), 'loadConfig').mockReturnValue({
      dbPath: ':memory:',
      deviceId: '',
      hooks: { promptSubmit: { enabled: false } },
    });

    const result = await runPromptSubmit(store, { prompt: 'anything' });
    expect(result).toBeNull();
  });
  describe('named projects', () => {
    beforeEach(async () => {
      await store.createProject('P0063', { content: 'TIM — Theoretically Infinite Memory' });
      await store.createProject('P0048', {
        content: 'hmem\nhmem — predecessor memory system (hmem-mcp + hmem-sync). ARCHIVED: read-only.',
      });
      await store.createProject('P0073', { content: 'team-up\nMulti-CLI agent roster.', aliases: ['team-up'] });
    });

    const scopes = (search: { mock: { calls: Array<[{ project?: string; query: string }]> } }) =>
      search.mock.calls.map(([o]) => [o.project, o.query]);

    it('also searches a project the prompt names, without its name as a search term', async () => {
      const search = vi.spyOn(store, 'search').mockResolvedValue([]);
      await runPromptSubmit(store, { prompt: 'Warum hat hmem-sync die falsche DB gelesen?', projectLabel: 'P0063' });
      expect(scopes(search)).toContainEqual(['P0063', expect.stringContaining('"hmem"')]);
      const named = scopes(search).find(([p]) => p === 'P0048');
      expect(named?.[1]).toContain('"sync"');
      expect(named?.[1]).not.toContain('"hmem"');

      search.mockClear();
      await runPromptSubmit(store, { prompt: 'Gehört das ins Team up Repo?', projectLabel: 'P0063' });
      expect(scopes(search).map(([p]) => p)).toEqual(['P0063', 'P0073']);
    });

    it('ignores names inside paths and the bound project itself', async () => {
      const search = vi.spyOn(store, 'search').mockResolvedValue([]);
      await runPromptSubmit(store, {
        prompt: 'Lies ~/projects/team-up/src/x.ts und /home/bbbee/hmem/store.ts für P0063',
        projectLabel: 'P0063',
      });
      expect(scopes(search).map(([p]) => p)).toEqual(['P0063']);
    });

    it('answers a recall question about a named project with its line, even when Jev keeps nothing', async () => {
      const noise = await store.write('Projekt-Start als Greenfield-Rewrite\nPhase 0.', { metadata: { kind: 'decision' } });
      vi.spyOn(store, 'search').mockResolvedValue([noise]);
      vi.spyOn(timCore, 'askJev').mockResolvedValue({ rel: { type: 'noul', noul: 0.2 } });

      const result = await runPromptSubmit(store, {
        prompt: 'Wenn ich dich frage, was dir zum Thema hmem einfällt: welche Erinnerungen kommen?',
        projectLabel: 'P0063',
        jev: true,
      });
      expect(result!.lines).toEqual([
        'TIM erinnert: P0048 — hmem · hmem — predecessor memory system (hmem-mcp + hmem-sync). ARCHIVED: read-only.'
          + ' · tim_load_project({ label: "P0048", bind: false })',
      ]);
    });

    it('adds no project line for a passing mention', async () => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      for (const prompt of ['Schick einen team-up Agenten los', 'Lies skills/tim-remember.ts für team-up']) {
        expect(await runPromptSubmit(store, { prompt, projectLabel: 'P0063', jev: true })).toBeNull();
      }
    });
  });

  describe('whole entries and cut marks', () => {
    const cutMark = (id: string) => `[cut, whole entry: tim_read({ id: "${id}", include_body: true })]`;
    const day = (iso: string) => iso.slice(0, 10);
    // First sentence says little, the catch is in the last one: the shape that misled agents.
    const middling = 'The importer reads CSV files from the inbox folder.\n\n'
      + 'It runs nightly and logs to stdout, one line per file it has seen. '.repeat(8)
      + '\nDates are DD.MM.YYYY, never ISO.';
    const long = [
      `Overview of the importer. ${'It has many parts and a long history. '.repeat(12)}`,
      `Scheduling runs nightly. ${'The timer is a systemd unit on the host. '.repeat(12)}`,
      'Quarantine: rows with a broken checksum go to the quarantine table.',
      `Appendix. ${'Nothing to see here either, move on. '.repeat(2)}`,
    ].join('\n\n');
    const quarantine = 'Quarantine: rows with a broken checksum go to the quarantine table. '
      + 'Appendix. Nothing to see here either, move on. Nothing to see here either, move on.';

    async function show(entry: { id: string }, prompt = 'importer') {
      vi.spyOn(store, 'search').mockResolvedValue([(await store.read(entry.id))!]);
      return (await runPromptSubmit(store, { prompt, jev: false }))?.lines ?? [];
    }

    it('shows a body of up to 700 characters whole, whitespace collapsed, unmarked', async () => {
      const entry = await store.write(`CSV importer\n${middling}`, { metadata: { kind: 'note' } });
      expect(middling.length).toBeGreaterThan(600);
      expect(await show(entry)).toEqual([
        `TIM erinnert (${day(entry.createdAt)}): CSV importer — ${middling.replace(/\s+/g, ' ')}`,
      ]);

      const exact = await store.write(`Exact\n${'x'.repeat(700)}`, { metadata: { kind: 'note' } });
      expect((await show(exact))[0]).toMatch(/x{700}$/);
      const over = await store.write(`Over\n${'x'.repeat(701)}`, { metadata: { kind: 'note' } });
      expect((await show(over))[0]).toMatch(/x{699}… \[cut, whole entry: /);
    });

    it('shows the best-matching passage of a longer body and says how to get the rest', async () => {
      const entry = await store.write(`CSV importer\n${long}`, { metadata: { kind: 'note' } });
      expect(await show(entry, 'where do rows with a broken checksum go')).toEqual([
        `TIM erinnert (${day(entry.createdAt)}): CSV importer — ${quarantine} ${cutMark(entry.id)}`,
      ]);
      // Between 700 and 1500 characters the passage is ranked too, not just the head.
      const shorter = await store.write(
        `Second importer\n${'Filler about the importer, nothing more.\n\n'.repeat(18)}Checksum: CRC32.`,
        { metadata: { kind: 'note' } },
      );
      expect((await show(shorter, 'which checksum'))[0]).toContain(`— Checksum: CRC32. ${cutMark(shorter.id)}`);
    });

    it('shows the text below the heading that matches, never the heading alone', async () => {
      const bug = [
        'The nightly import loses rows whose checksum is wrong; found on 2026-11-02 while comparing totals.',
        `## Symptom\n\n${'Totals in the report are lower than in the source file. '.repeat(5)}`,
        `## Cause\n\n${'The reader skips a row it cannot verify and logs nothing. '.repeat(4)}`,
        '## Fix for the checksum\n\nUse CRC32C with the seed 0xFFFFFFFF, not CRC32.',
      ].join('\n\n');
      expect(bug.length).toBeGreaterThan(700);
      expect(bug.length).toBeLessThan(1500);
      const entry = await store.write(`Checksum rows vanish\n${bug}`, { metadata: { kind: 'bug' } });
      const fix = '## Fix for the checksum Use CRC32C with the seed 0xFFFFFFFF, not CRC32.';
      expect(await show(entry, 'Was war der fix for checksum?')).toEqual([
        `TIM erinnert (${day(entry.createdAt)}): Checksum rows vanish — ${fix} ${cutMark(entry.id)}`,
      ]);
      vi.spyOn(store, 'searchFailures').mockResolvedValue([entry]);
      vi.spyOn(store, 'search').mockResolvedValue([]);
      expect((await runPromptSubmit(store, { prompt: 'Deploy the fix for checksum', jev: false }))!.lines).toEqual([
        `TIM guard (bug): Checksum rows vanish [${entry.id}] — ${fix} ${cutMark(entry.id)}`,
      ]);

      // The matching words may be split between a heading and its text, and a title heading ties.
      const runbook = await store.write(`Runbook\n# Deploy runbook\n\n${[
        `## Production\n\n${'Merge to main and wait for the green build of the image. '.repeat(16)}`,
        '## Rollback\n\n- Start the deploy job again with the previous tag.\n- Then clear the cache.',
      ].join('\n\n')}`, { metadata: { kind: 'note' } });
      expect((await show(runbook, 'deploy rollback'))[0]).toContain(
        '— ## Rollback - Start the deploy job again with the previous tag. - Then clear the cache. [cut');

      const crlf = await store.write(`Vanished rows\n${bug.replace(/\n/g, '\r\n')}`, { metadata: { kind: 'bug' } });
      expect((await show(crlf, 'the fix for checksum'))[0]).toContain(`— ${fix} [cut`);

      // A heading in bold, and a body over 1500 characters.
      const queue = await store.write(`Queue choice\n${[
        'We compared three systems. '.repeat(60),
        '**Decision: queue broker**',
        'NATS JetStream, because it runs as one binary.',
      ].join('\n\n')}`, { metadata: { kind: 'note' } });
      expect((await show(queue, 'which queue broker did we take'))[0]).toContain('NATS JetStream, because it runs as one binary. [cut');
    });

    it('fills the line with the text after the matching part', async () => {
      const entry = await store.write(`Importer\n${long}`, { metadata: { kind: 'note' } });
      expect((await show(entry, 'scheduling'))[0]).toContain(`on the host. ${quarantine} ${cutMark(entry.id)}`);
      const [line] = await show(entry, 'overview');
      expect(line).toMatch(/— Overview of the importer\. .*Scheduling runs nightly\. .*… \[cut, /);
      expect(line!.length).toBeLessThan(860);
    });

    it('does not repeat an entry that is only a title, and marks a cut title', async () => {
      const one = await store.write('Importer dates are DD.MM.YYYY', { metadata: { kind: 'note' } });
      expect(await show(one)).toEqual([`TIM erinnert (${day(one.createdAt)}): Importer dates are DD.MM.YYYY`]);
      const titled = await store.write(`${'importer '.repeat(40)}\nBody.`, { metadata: { kind: 'note' } });
      const [line] = await show(titled);
      expect(line!.length).toBeLessThan(360);
      expect(line).toContain(cutMark(titled.id));
    });

    it('applies the same rule to guard lines', async () => {
      const whole = await store.write(`Importer deploy fails\n${middling}`, { metadata: { kind: 'learning' } });
      const cut = await store.write(`Importer deploy hangs\n${long}`, { metadata: { kind: 'error' } });
      vi.spyOn(store, 'search').mockResolvedValue([]);
      vi.spyOn(store, 'searchFailures').mockResolvedValue([whole, cut]);
      const result = await runPromptSubmit(store, { prompt: 'Deploy the importer, mind the broken checksum rows', jev: false });
      expect(result!.lines).toEqual([
        `TIM guard (learning): Importer deploy fails [${whole.id}] — ${middling.replace(/\s+/g, ' ')}`,
        `TIM guard (error): Importer deploy hangs [${cut.id}] — ${quarantine} ${cutMark(cut.id)}`,
      ]);
    });

    it('marks the part Jev picked, and leaves a body it had no choice about whole', async () => {
      const parts = await store.write('Importer\n- Reads CSV files.\n- Dates are DD.MM.YYYY.', { metadata: { kind: 'note' } });
      const single = await store.write(`Importer rule\n${'dates and times '.repeat(25)}are DD.MM.YYYY.`, { metadata: { kind: 'note' } });
      vi.spyOn(store, 'search').mockResolvedValue([parts, single]);
      vi.spyOn(store, 'searchFailures').mockResolvedValue([parts]);
      vi.spyOn(timCore, 'askJev').mockResolvedValue({
        rel: { type: 'noul', noul: 0.9 },
        focus: { type: 'choice', choice: 's1', probabilities: {}, confidence: 0.9 },
      });
      const result = await runPromptSubmit(store, { prompt: 'importer dates', jev: true });
      expect(result!.lines).toEqual([
        `TIM erinnert (${day(parts.createdAt)}): Importer — - Dates are DD.MM.YYYY. ${cutMark(parts.id)}`,
        `TIM erinnert (${day(single.createdAt)}): Importer rule — ${single.content} [${single.id}]`,
        `TIM guard (note): Importer [${parts.id}] — - Dates are DD.MM.YYYY. ${cutMark(parts.id)}`,
      ]);
    });

    it('skips empty schema sections but not a section someone wrote in', async () => {
      const project = await store.createProject('P0042', { content: 'Importer' });
      await ensureProjectSchema(store, 'P0042');
      const sections = await store.getChildren(project.id);
      const rules = sections.find(s => s.title === 'Rules')!;
      expect(rules.metadata.kind).toBe('section');
      expect(await show(rules, 'constraints and conventions')).toEqual([]);
      const bare = await store.write('Conventions', { parentId: project.id, metadata: { kind: 'section' } });
      expect(await show(bare, 'conventions')).toEqual([]);

      // tim_write stamps kind "section" on any note written directly under a project.
      const note = await store.write('Importer dates are DD.MM.YYYY', { parentId: project.id, metadata: { kind: 'section' } });
      expect(await show(note, 'dates')).toHaveLength(1);
      await new Promise(resolve => setTimeout(resolve, 5));
      await store.update(rules.id, { content: 'Dates are DD.MM.YYYY.' });
      expect((await show(rules, 'dates'))[0]).toContain('Rules — Dates are DD.MM.YYYY.');
    });

    it('never shows an entry that is secret or sits below a secret one', async () => {
      const secret = await store.write('Vault importer\npassword is hunter2', { metadata: { kind: 'note', secret: true } });
      const child = await store.write('Importer login\npassword is hunter3', { parentId: secret.id, metadata: { kind: 'learning' } });
      // A child synced in before its parent was marked carries no flag of its own.
      store.getDb().prepare("UPDATE entries SET metadata = json_remove(metadata, '$.secret') WHERE id = ?").run(child.id);
      const hits = [(await store.read(secret.id))!, (await store.read(child.id))!];
      expect(hits[1]!.metadata.secret).toBeUndefined();
      vi.spyOn(store, 'search').mockResolvedValue(hits);
      vi.spyOn(store, 'searchFailures').mockResolvedValue(hits);
      expect(await runPromptSubmit(store, { prompt: 'Deploy the importer', jev: false })).toBeNull();
    });

    it('stays under the 10,000 character cap of Claude Code hooks', async () => {
      const big = await Promise.all(Array.from({ length: 6 }, (_, i) => store.write(
        `${i} ${'importer '.repeat(200)}\n${`${i} importer `.repeat(2000)}`,
        { metadata: { kind: 'error' } },
      )));
      vi.spyOn(store, 'search').mockResolvedValue(big);
      vi.spyOn(store, 'searchFailures').mockResolvedValue(big.slice(0, 3));
      for (let n = 10; n < 40; n++) {
        await store.createProject(`P00${n}`, { content: `importer\n${'An importer project. '.repeat(20)}` });
      }
      const result = await runPromptSubmit(store, { prompt: 'Deploy the importer, do you remember importer?', jev: false, timeoutMs: 5000 });
      expect(result!.lines.filter(l => l.startsWith('TIM erinnert (')).length).toBe(3);
      expect(result!.context.length).toBeLessThanOrEqual(8000);
      expect(result!.context).toBe(result!.lines.join('\n'));
    });
  });

  describe('with Jev', () => {
    const summary = [
      '- **Soak:** 20h stable, RSS 116 MB.',
      '- **WorldClock:** Decay now runs on WorldClock events; stopped clocks cause no decay.',
      '- **Open:** review large clock jumps.',
    ].join('\n');

    async function twoHits() {
      const batch = await store.write(`Batch 2\n${summary}`, { metadata: { kind: 'batch-summary' } });
      const noise = await store.write('Ledger hash for iteration 3\nNothing else.', { metadata: { kind: 'commit' } });
      vi.spyOn(store, 'search').mockResolvedValue([noise, batch]);
      return { batch, noise };
    }

    it('keeps only hits Jev judges relevant and shows the part it picked', async () => {
      const { batch } = await twoHits();
      const ask = vi.spyOn(timCore, 'askJev').mockImplementation(async (_c, state) => {
        const relevant = String((state as { memory: string }).memory).startsWith('Batch 2');
        return relevant
          ? { rel: { type: 'noul', noul: 0.9 }, focus: { type: 'choice', choice: 's1', probabilities: {}, confidence: 0.95 } }
          : { rel: { type: 'noul', noul: 0.1 } };
      });

      const result = await runPromptSubmit(store, { prompt: 'decay an die worldclock knüpfen', jev: true });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(result!.lines).toHaveLength(1);
      expect(result!.lines[0]).toContain('Decay now runs on WorldClock events');
      expect(result!.lines[0]).not.toContain('Soak');
      // One bullet of three: the line has to say so.
      expect(result!.lines[0]).toContain(`[cut, whole entry: tim_read({ id: "${batch.id}", include_body: true })]`);
    });

    it('stays silent when Jev finds nothing relevant', async () => {
      await twoHits();
      vi.spyOn(timCore, 'askJev').mockResolvedValue({ rel: { type: 'noul', noul: 0.2 } });
      expect(await runPromptSubmit(store, { prompt: 'decay worldclock', jev: true })).toBeNull();
    });

    it('falls back to the plain lines when Jev does not answer', async () => {
      await twoHits();
      vi.spyOn(timCore, 'askJev').mockResolvedValue(null);
      const result = await runPromptSubmit(store, { prompt: 'decay worldclock', jev: true });
      expect(result!.lines).toHaveLength(2);
      expect(result!.lines[0]).toContain('Ledger hash');
    });

    it('lets Jev drop guard hits that only share words', async () => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      const useful = await store.write('Strato deploy needs daemon-reload\nOld unit stays otherwise.', { metadata: { kind: 'learning' } });
      const chance = await store.write('Strato invoice deploy note\nUnrelated.', { metadata: { kind: 'error' } });
      vi.spyOn(store, 'searchFailures').mockResolvedValue([chance, useful]);
      vi.spyOn(timCore, 'askJev').mockImplementation(async (_c, state) => ({
        rel: { type: 'noul', noul: String((state as { memory: string }).memory).includes('daemon') ? 0.9 : 0.1 },
      }));

      const result = await runPromptSubmit(store, { prompt: 'Deploye das auf Strato', jev: true });
      expect(result!.lines).toEqual([expect.stringContaining(`TIM guard (learning): Strato deploy needs daemon-reload [${useful.id}]`)]);
    });

    it('judges guard hits for prompts without a known action verb', async () => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      const upload = await store.write('rmapi put is broken\nUse the sync fox v3 upload.', { metadata: { kind: 'learning' } });
      const guard = vi.spyOn(store, 'searchFailures').mockResolvedValue([upload]);
      vi.spyOn(timCore, 'askJev').mockResolvedValue({ rel: { type: 'noul', noul: 0.9 } });

      const result = await runPromptSubmit(store, { prompt: 'Schick das PDF aufs reMarkable', jev: true });
      expect(guard).toHaveBeenCalled();
      expect(result!.lines).toEqual([expect.stringContaining(`TIM guard (learning): rmapi put is broken [${upload.id}]`)]);
    });

    it('shows unjudged guard hits only behind a known action verb when Jev does not answer', async () => {
      vi.spyOn(store, 'search').mockResolvedValue([]);
      const hit = await store.write('Sync passphrase lives in .mcp.json\nNot in .env.', { metadata: { kind: 'error' } });
      vi.spyOn(store, 'searchFailures').mockResolvedValue([hit]);
      vi.spyOn(timCore, 'askJev').mockResolvedValue(null);

      expect(await runPromptSubmit(store, { prompt: 'Erklär mir den Sync', jev: true })).toBeNull();
      const result = await runPromptSubmit(store, { prompt: 'Installiere den Sync neu', jev: true });
      expect(result!.lines).toEqual([expect.stringContaining(`[${hit.id}]`)]);
    });

    it('never sends secret entries to Jev', async () => {
      const secret = await store.write('Vault note\nroot password is hunter2', { metadata: { kind: 'note', secret: true } });
      vi.spyOn(store, 'search').mockResolvedValue([secret]);
      const ask = vi.spyOn(timCore, 'askJev');
      await runPromptSubmit(store, { prompt: 'vault password note', jev: true });
      expect(ask).not.toHaveBeenCalled();
    });

    it('ignores slash-command and shell output', async () => {
      await twoHits();
      const ask = vi.spyOn(timCore, 'askJev');
      for (const prompt of [
        '<local-command-stdout>Bye!</local-command-stdout>',
        '<bash-input>cursor-agent login</bash-input>',
        '<bash-stdout>done</bash-stdout><bash-stderr></bash-stderr>',
      ]) expect(await runPromptSubmit(store, { prompt, jev: true })).toBeNull();
      expect(ask).not.toHaveBeenCalled();
    });

    it('does not call Jev unless enabled', async () => {
      await twoHits();
      const ask = vi.spyOn(timCore, 'askJev');
      await runPromptSubmit(store, { prompt: 'decay worldclock' });
      expect(ask).not.toHaveBeenCalled();
    });

    it('splits summaries at bullets and prose at sentences, not at German abbreviations', () => {
      expect(recallUnits(summary)).toHaveLength(3);
      expect(recallUnits('Wir nutzen z. B. die API ggf. mit v1.2.3 weiter. Danach kommt der Rest vom Plan.')).toEqual([
        'Wir nutzen z. B. die API ggf. mit v1.2.3 weiter.',
        'Danach kommt der Rest vom Plan.',
      ]);
    });
  });

describe('Interfaces passages in prompt recall', () => {
  let dir: string;
  let store: TimStore;
  // Shape of a real 14 KB Interfaces entry: one topic per line, no blank lines, the answer
  // far past the 12 parts and 1500 characters a recall used to look at.
  const filler = (n: number) => `Topic ${n}: endpoint /api/v${n} serves the app; deploy via the usual script, see docs/topic-${n}.md. `.repeat(6);
  const assets = 'Asset sheets: static/assets/prebuilt/<key>{,_layers,_thumb}.png. <key>_layers.png RGBA: R part index, G light, B ink, A figure. Rebuild: tools/bake_layers.py <key>. After repairing a prebuilt sheet run `app asset recopy <key>|all`.';
  const body = [...Array.from({ length: 10 }, (_, n) => filler(n)), assets, ...Array.from({ length: 10 }, (_, n) => filler(n + 10))].join('\n');

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-iface-recall-'));
    store = new TimStore(path.join(dir, 'test.db'));
    const project = await store.createProject('P0097', { content: 'game' });
    await setProjectInterfaces(store, 'P0097', body);
    // Short entries that share a word crowd a long body out of the FTS pool.
    for (let n = 0; n < 15; n++) {
      await store.write(`Prebuilt asset idea ${n}\nSheets for fighter ${n}.`, { parentId: project.id, tags: ['#assets', '#idea'] });
    }
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a prompt naming the subsystem gets that passage, whole, with the entry id', async () => {
    const iface = (await getProjectInterfaces(store, 'P0097'))!;
    for (const prompt of [
      'How are the prebuilt asset sheets layered, and how do I repair one?',
      'Wie sind die prebuilt Asset Sheets geschichtet und wie repariere ich eins?',
    ]) {
      const result = await runPromptSubmit(store, { prompt, projectLabel: 'P0097', jev: false });
      const line = result?.lines.find(l => l.startsWith('TIM erinnert (Interfaces'));
      expect(line, prompt).toBe(`TIM erinnert (Interfaces, updated ${iface.updatedAt.slice(0, 10)}): ${assets} [cut, whole entry: tim_read({ id: "${iface.id}", include_body: true })]`);
    }
  });

  it('a prompt that only grazes the entry gets nothing from it', async () => {
    for (const prompt of [
      'Deploy the app now',
      'Bitte schreib die Release Notes für das Update, erwähne die neuen Sheets und dass das Deploy-Script jetzt schneller ist, und schick sie an Benni',
    ]) {
      const result = await runPromptSubmit(store, { prompt, projectLabel: 'P0097', jev: false });
      expect(result?.lines.some(l => l.startsWith('TIM erinnert (Interfaces')) ?? false, prompt).toBe(false);
    }
  });

  it('a short Interfaces entry is shown whole', async () => {
    const short = 'Asset sheets: static/assets/prebuilt/<key>_layers.png.\nRepair a sheet: `app asset recopy <key>`.';
    const iface = await setProjectInterfaces(store, 'P0097', short);
    const result = await runPromptSubmit(store, { prompt: 'repair the asset sheets', projectLabel: 'P0097', jev: false });
    expect(result!.lines[0]).toBe(`TIM erinnert (Interfaces, updated ${iface.updatedAt.slice(0, 10)}): ${short.replace('\n', ' ')} [${iface.id}]`);
  });

  it('long bodies split at lines and lead with the best-matching part', () => {
    expect(recallUnits(body, ['sheets', 'layered', 'repair'])[0]).toBe(assets);
    expect(recallUnits('one\ntwo\nthree')).toEqual(['one', 'two', 'three']);
  });
});

});
