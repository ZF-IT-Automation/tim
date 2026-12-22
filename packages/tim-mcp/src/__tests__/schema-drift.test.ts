import { describe, it, expect } from 'vitest';
import { TOOL_DEFS, toolInputSchema } from '../server.js';

describe('ListTools schema drift', () => {
  it('every zod schema property appears in generated inputSchema', () => {
    for (const def of TOOL_DEFS) {
      const json = toolInputSchema(def.schema);
      const zodKeys = Object.keys(def.schema.shape);
      const jsonKeys = Object.keys(json.properties ?? {});
      expect(jsonKeys.sort(), `${def.name} missing keys`).toEqual(zodKeys.sort());
    }
  });
});
