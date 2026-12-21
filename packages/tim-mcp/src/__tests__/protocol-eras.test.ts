// The server speaks MCP revision 2026-07-28 next to the initialize-based
// protocol, on stdio and on /mcp, and serves TIM's skills and its
// instructions to both. Round trips go through the SDK client.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Client, StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { SKILLS_DIR } from 'tim-skills';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { childServerCwd, childServerDbPath, isolateChildServerCwd } from './helpers/child-server-workspace.js';
isolateChildServerCwd();

const SERVER_PATH = path.resolve(__dirname, '..', '..', 'dist', 'server.js');
const MODERN = { versionNegotiation: { mode: { pin: '2026-07-28' } } };

describe('protocol eras', () => {
  type HttpServerHandle = Awaited<ReturnType<(typeof import('../server.js'))['createHttpServer']>>;

  let scratchDir: string;
  let handle: HttpServerHandle;
  let client: Client | undefined;
  const savedEnv = { TIM_DB_PATH: process.env.TIM_DB_PATH, TIM_MCP_TOOLS: process.env.TIM_MCP_TOOLS };

  beforeAll(async () => {
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-eras-'));
    process.env.TIM_DB_PATH = path.join(scratchDir, 'http.db');
    // The full registry: the eight internal tools are the ones that used to carry the extra field.
    process.env.TIM_MCP_TOOLS = 'all';
    const { createHttpServer } = await import('../server.js');
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  afterAll(async () => {
    await handle.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(scratchDir, { recursive: true, force: true });
  });

  async function connect(transport: Transport, options?: typeof MODERN): Promise<Client> {
    client = new Client({ name: 'era-test', version: '0.0.1' }, options);
    await client.connect(transport);
    return client;
  }

  function stdioTransport(env: Record<string, string> = {}): StdioClientTransport {
    return new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_PATH],
      cwd: childServerCwd(),
      env: { ...process.env, TIM_DB_PATH: childServerDbPath(), ...env } as Record<string, string>,
      stderr: 'ignore',
    });
  }

  const httpTransport = () => new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${handle.port}/mcp`));

  /**
   * tools/list and one read-only call. The SDK client drops tool members the spec does not define, so the listing is
   * also read off the wire. Returns the tools/list result as it crossed the wire.
   */
  async function roundTrip(connected: Client, transport: Transport): Promise<object> {
    const wire: unknown[] = [];
    const deliver = transport.onmessage;
    transport.onmessage = (message, extra) => {
      wire.push(message);
      deliver?.(message, extra);
    };

    const { tools } = await connected.listTools();
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['tim_read', 'tim_error_log']));
    const listResult = wire
      .map(message => (message as { result?: { tools?: object[] } }).result)
      .find(result => Array.isArray(result?.tools))!;
    const listed = listResult.tools!;
    expect(listed).toHaveLength(tools.length);
    expect(listed.filter(tool => 'internal' in tool)).toEqual([]);
    expect(listed.find(tool => (tool as { name: string }).name === 'tim_doctor'))
      .toMatchObject({ annotations: { readOnlyHint: true } });

    const doctor = await connected.callTool({ name: 'tim_doctor', arguments: {} });
    expect(doctor.isError).toBeFalsy();
    expect((doctor.content[0] as { text: string }).text).toContain('TIM Doctor');
    return listResult;
  }

  // The list is the same for every client of the process, so a 2026-07-28 client may share and keep it.
  const CACHEABLE = { ttlMs: 300_000, cacheScope: 'public' };

  const SKILL_NAMES = fs.readdirSync(SKILLS_DIR).sort();
  const SKILLS_CAPABILITIES = {
    tools: {},
    resources: { listChanged: true },
    extensions: { 'io.modelcontextprotocol/skills': { directoryRead: true } },
  };

  async function expectModern(connected: Client, capabilities: object = SKILLS_CAPABILITIES): Promise<void> {
    expect(connected.getProtocolEra()).toBe('modern');
    expect(connected.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    const discovered = await connected.discover();
    expect(discovered.supportedVersions).toEqual(['2026-07-28']);
    expect(discovered.capabilities).toEqual(capabilities);
    expect(connected.getServerVersion()?.name).toBe('tim-mcp');
  }

  /** What TIM is, the working loop and every skill name; `pointer` is the sentence for hosts that list no skills. */
  function expectInstructions(connected: Client, pointer: boolean): void {
    const instructions = connected.getInstructions()!;
    expect(instructions).toContain('tim_load_project');
    for (const name of SKILL_NAMES) expect(instructions).toContain(name);
    expect(instructions.includes('skill://<name>/SKILL.md')).toBe(pointer);
    expect(instructions.length).toBeLessThan(1000);
  }

  /**
   * skills/list, then every file of one skill that has supporting files through resources/read.
   * SkillsClient refuses a listing entry without valid digests and a file whose size or digest differs.
   */
  async function expectSkills(connected: Client): Promise<void> {
    const skills = new SkillsClient(connected);
    const listed = (await skills.list()).skills;
    expect(listed.map(skill => skill.frontmatter.name)).toEqual(SKILL_NAMES);
    expect(SKILL_NAMES).toContain('tim-using');

    const skill = listed.find(entry => Array.isArray(entry.resources) && entry.resources.length > 1)!;
    const uris = (skill.resources as Array<{ uri: string }>).map(resource => resource.uri);
    expect(uris).toContain(skill.uri);
    for (const uri of uris) {
      const file = await skills.read(skill, uri);
      expect(file.verified).toBe(true);
      expect(file.text).toBe(fs.readFileSync(path.join(SKILLS_DIR, uri.slice('skill://'.length)), 'utf8'));
    }
  }

  it('serves 2026-07-28 over stdio', async () => {
    const transport = stdioTransport();
    const connected = await connect(transport, MODERN);
    await expectModern(connected);
    expectInstructions(connected, true);
    await expectSkills(connected);
    expect(await roundTrip(connected, transport)).toMatchObject(CACHEABLE);
  }, 20_000);

  it('serves 2026-07-28 over /mcp', async () => {
    const transport = httpTransport();
    const connected = await connect(transport, MODERN);
    await expectModern(connected);
    expectInstructions(connected, true);
    await expectSkills(connected);
    expect(await roundTrip(connected, transport)).toMatchObject(CACHEABLE);
  }, 20_000);

  it('serves an initialize-based client over /mcp', async () => {
    const transport = httpTransport();
    const connected = await connect(transport);
    expect(connected.getProtocolEra()).toBe('legacy');
    expect(connected.getServerVersion()?.name).toBe('tim-mcp');
    expect(connected.getServerCapabilities()).toEqual(SKILLS_CAPABILITIES);
    expectInstructions(connected, true);
    await expectSkills(connected);
    // Cache fields belong to 2026-07-28; an older client must not receive them.
    expect(await roundTrip(connected, transport)).not.toHaveProperty('ttlMs');
  }, 20_000);

  it('serves no skills when skills.delivery is "files"', async () => {
    const home = path.join(scratchDir, 'files-home');
    fs.mkdirSync(path.join(home, '.tim'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tim', 'config.json'), JSON.stringify({ skills: { delivery: 'files' } }));
    const transport = stdioTransport({ HOME: home });
    const connected = await connect(transport, MODERN);
    // Neither the extension nor resources: the server looks as it did before it served skills.
    await expectModern(connected, { tools: {} });
    expectInstructions(connected, false);
    await expect(connected.readResource({ uri: 'skill://tim-using/SKILL.md' })).rejects.toThrow();
    await roundTrip(connected, transport);
  }, 20_000);
});
