import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { once } from 'events';

// restore runs scripts/tim-mcp-stop.sh, which kills every tim-mcp on the
// machine. No script and no pgrep may really run from here.
const scripts = vi.hoisted(() => [] as string[]);
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFileSync: (file: string) => {
    if (file === 'pgrep') throw Object.assign(new Error('no process matched'), { status: 1 });
    scripts.push(path.basename(file));
    return '';
  },
}));

import { cmdRestore } from '../restore.js';

const Database = require('better-sqlite3');

describe('tim restore safety copy', () => {
  let home: string;
  let dbPath: string;
  let snapshot: string;
  let snapshotDir: string;
  let output: string[];

  function titles(file: string): string[] {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return db.prepare('SELECT title FROM entries ORDER BY title').pluck().all();
    } finally {
      db.close();
    }
  }

  /**
   * Live database whose rows after the snapshot exist only in the WAL, as a
   * killed server leaves it: closing the connection would checkpoint them, so
   * the files are taken from under it.
   */
  function liveWithUncheckpointedWal(): void {
    const serverDb = path.join(home, 'server.db');
    const db = new Database(serverDb);
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    db.exec('CREATE TABLE entries (title TEXT)');
    db.prepare('INSERT INTO entries VALUES (?)').run('before');
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(serverDb, snapshot);
    const insert = db.prepare('INSERT INTO entries VALUES (?)');
    for (let i = 0; i < 20; i++) insert.run(`later ${String(i).padStart(2, '0')}`);
    fs.copyFileSync(serverDb, dbPath);
    fs.copyFileSync(`${serverDb}-wal`, `${dbPath}-wal`);
    db.close();
    expect(fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);
  }

  function safetyCopies(): string[] {
    if (!fs.existsSync(snapshotDir)) return [];
    return fs.readdirSync(snapshotDir).filter((f) => f.startsWith('pre-restore-'));
  }

  function liveBytes(): Buffer[] {
    return [dbPath, `${dbPath}-wal`].map((f) => fs.readFileSync(f));
  }

  const restore = () => cmdRestore(['--force', '--from', snapshot]);

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-restore-safety-'));
    snapshotDir = path.join(home, '.tim', 'snapshots');
    fs.mkdirSync(path.join(home, '.tim'));
    dbPath = path.join(home, '.tim', 'tim.db');
    snapshot = path.join(home, 'snap.db');
    vi.stubEnv('HOME', home);
    vi.stubEnv('TIM_DB_PATH', dbPath);
    output = [];
    scripts.length = 0;
    const capture = (...args: unknown[]) => void output.push(args.join(' '));
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ['the snapshots folder exists', true],
    ['the snapshots folder is missing', false],
  ])('holds the rows that were only in the WAL: %s', async (_name, folderExists) => {
    if (folderExists) fs.mkdirSync(snapshotDir);
    liveWithUncheckpointedWal();
    const before = titles(dbPath);
    expect(before).toHaveLength(21);
    fs.chmodSync(dbPath, 0o600);

    await restore();

    expect(titles(dbPath)).toEqual(['before']);
    const copies = safetyCopies();
    expect(copies).toHaveLength(1);
    const copy = path.join(snapshotDir, copies[0]!);
    expect(titles(copy)).toEqual(before);
    expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
    expect(output.join('\n')).toContain(`safety copy written: ${copy}`);
  });

  it('refuses a damaged snapshot before it stops anything or touches the live database', async () => {
    liveWithUncheckpointedWal();
    // Valid header, broken pages: what a torn copy looks like.
    const bytes = fs.readFileSync(snapshot);
    bytes.fill(0xff, 100);
    fs.writeFileSync(snapshot, bytes);
    const before = liveBytes();

    await expect(restore()).rejects.toThrow('exit 1');

    expect(output.join('\n')).toMatch(/snapshot is damaged/);
    expect(liveBytes()).toEqual(before);
    expect(titles(dbPath)).toHaveLength(21);
    expect(scripts).toEqual([]);
  });

  it('leaves the live database unchanged when the safety copy cannot be written', async () => {
    liveWithUncheckpointedWal();
    fs.writeFileSync(snapshotDir, 'a file where the folder should be');
    const before = liveBytes();

    await expect(restore()).rejects.toThrow('exit 1');

    expect(output.join('\n')).toMatch(/cannot create safety copy/);
    expect(liveBytes()).toEqual(before);
    expect(titles(dbPath)).toHaveLength(21);
  });

  // The backup API reports success, with nothing copied, when it meets a lock.
  it.each([
    ['WAL with an exclusive locking mode', 'WAL', "db.pragma('locking_mode = EXCLUSIVE'); insert()"],
    ['a rollback journal with an exclusive transaction', 'DELETE', "insert(); db.exec('BEGIN EXCLUSIVE')"],
  ])('leaves the live database unchanged when another process locks it: %s', async (_name, mode, lock) => {
    const db = new Database(dbPath);
    db.pragma(`journal_mode = ${mode}`);
    db.exec("CREATE TABLE entries (title TEXT); INSERT INTO entries VALUES ('before')");
    db.close();
    fs.copyFileSync(dbPath, snapshot);
    const holder = spawn(
      process.execPath,
      [
        '-e',
        `const db = new (require(${JSON.stringify(require.resolve('better-sqlite3'))}))(process.argv[1]);
         const insert = () => db.exec("INSERT INTO entries VALUES ('later')");
         ${lock};
         console.log('locked');
         setInterval(() => {}, 1000);`,
        dbPath,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    try {
      await once(holder.stdout!, 'data');
      const before = fs.readFileSync(dbPath);

      await expect(restore()).rejects.toThrow('exit 1');

      expect(output.join('\n')).toMatch(/cannot create safety copy: database is locked/);
      expect(output.join('\n')).not.toMatch(/safety copy written/);
      expect(safetyCopies()).toEqual([]);
      expect(fs.readFileSync(dbPath)).toEqual(before);
    } finally {
      const exited = once(holder, 'exit');
      holder.kill('SIGKILL');
      await exited;
    }
    expect(titles(dbPath)).toEqual(['before', 'later']);
  }, 30_000);

  it('still restores over a damaged live database and keeps its files', async () => {
    liveWithUncheckpointedWal();
    const broken = Buffer.from('not a database any more'.repeat(200));
    fs.writeFileSync(dbPath, broken);
    fs.writeFileSync(`${dbPath}-wal`, 'leftover wal');

    await restore();

    expect(titles(dbPath)).toEqual(['before']);
    const copy = path.join(snapshotDir, safetyCopies().find((f) => f.endsWith('.db'))!);
    expect(fs.readFileSync(copy)).toEqual(broken);
    expect(fs.readFileSync(`${copy}-wal`, 'utf8')).toBe('leftover wal');
    expect(output.join('\n')).toContain(copy);
  });

  // `--list` only: it ends before the stop script, which would run for real in a child process.
  it('starts on the damaged database that every other command sends to it', () => {
    fs.writeFileSync(dbPath, 'not a database any more');
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [path.resolve(__dirname, '../../dist/cli.js'), ...args], { encoding: 'utf8' });

    const doctor = cli('doctor');
    expect(doctor.status).toBe(1);
    expect(doctor.stderr).toContain("then 'tim restore'");
    const list = cli('restore', '--list');
    expect(list.stderr).not.toContain('FATAL');
    expect(list.status).toBe(0);
  });
});
