import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, type StdioServerParameters } from '@modelcontextprotocol/client/stdio';
import { loadConfig } from 'tim-core';
import * as os from 'os';
import * as path from 'path';

export interface UnsummarizedExchange {
  seq: number;
  userId: string;
  userContent: string;
  agentId: string | null;
  agentContent: string | null;
}

export interface UnsummarizedBatch {
  sessionId: string;
  summaryNodeId: string;
  exchangesNodeId: string;
  batchIndex: number;
  batchSize: number;
  exchanges: UnsummarizedExchange[];
  hasMore: boolean;
  previousSummaries: string[];
  sessionMeta: Record<string, string | undefined>;
  /** Project's existing content tags for the prompt to reuse; absent if unknown. */
  vocabulary?: string[];
}

function dbPathFromEnv(): string {
  if (process.env.TIM_DB_PATH) return process.env.TIM_DB_PATH;
  const config = loadConfig();
  return config.dbPath || path.join(os.homedir(), '.tim', 'tim.db');
}

export function timMcpServerParams(): StdioServerParameters {
  const serverPath = process.env.TIM_MCP_PATH
    || path.resolve(__dirname, '..', '..', 'tim-mcp', 'dist', 'server.js');
  return {
    // The running node, not PATH's: under tim-mcp.service (nvm node, no PATH)
    // a bare 'node' failed with spawn ENOENT and the batch was lost.
    command: process.execPath,
    args: [serverPath],
    env: { ...process.env, TIM_DB_PATH: dbPathFromEnv() },
  };
}

export async function connectTimMcp(): Promise<Client> {
  const client = new Client({ name: 'tim-summarizer', version: '0.1.0-alpha' }, { capabilities: {} });
  await client.connect(new StdioClientTransport(timMcpServerParams()));
  return client;
}

function parseToolJson<T>(result: { content?: Array<{ type: string; text?: string }>; isError?: boolean }): T {
  const text = result.content?.find(c => c.type === 'text')?.text ?? '';
  if (result.isError) {
    throw new Error(text || 'MCP tool error');
  }
  return JSON.parse(text) as T;
}

export async function callTimTool<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  return parseToolJson<T>(result as { content?: Array<{ type: string; text?: string }>; isError?: boolean });
}
