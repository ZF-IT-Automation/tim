// Golden record of what agents see in tools/list: every tool's name,
// description, input schema and annotations. Agents steer by the strings, so a
// dependency upgrade (zod, MCP SDK) must not change them unnoticed, and hosts
// act on the annotations (parallel calls, repeats after a reconnect). An
// intended change is recorded with `vitest -u`.

import { describe, it, expect } from 'vitest';
import { TOOL_DEFS, toolInputSchema } from '../server.js';

describe('tools/list golden', () => {
  it('tool names, descriptions, input schemas and annotations are unchanged', async () => {
    const tools = TOOL_DEFS.map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: toolInputSchema(def.schema),
      annotations: def.annotations,
    }));
    await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(
      './__snapshots__/tools-list.golden.json',
    );
  });
});
