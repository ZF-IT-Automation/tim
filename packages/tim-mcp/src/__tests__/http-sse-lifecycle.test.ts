import { describe, it, expect, afterEach, vi } from 'vitest';
import * as http from 'node:http';
import { TimStore } from 'tim-store';
import { createHttpServer } from '../server.js';

// What TIM puts around the SDK's /mcp handler, and how the listener goes away.
describe('HTTP endpoint lifecycle', () => {
  let handle: Awaited<ReturnType<typeof createHttpServer>> | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await handle?.close();
    handle = undefined;
  });

  const toolsList = (pad = 0) => ({
    jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { pad: 'x'.repeat(pad) } },
  });

  function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`http://127.0.0.1:${handle!.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });
  }

  it('close() does not wait for an idle keep-alive connection', async () => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    // fetch keeps the socket open after the response; node drops it after 5 s on its own.
    const res = await post('/mcp', toolsList());
    expect(res.status).toBe(200);
    await res.text();

    const started = Date.now();
    await handle.close();
    handle = undefined;
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  // A daemon that gets SIGTERM during a slow or hung tool call must still go away.
  it.each([
    ['an initialize-era', {}, {}],
    ['a 2026-07-28', { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'tim_read' }, {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
    }],
  ])('close() does not wait for %s tool call that is still running', async (_era, headers, meta) => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    const running = new Promise<void>(entered => {
      vi.spyOn(TimStore.prototype, 'read').mockImplementation(() => {
        entered();
        return new Promise(() => {}); // never answers
      });
    });
    const call = post('/mcp', {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tim_read', arguments: { id: 'L0001' }, ...meta },
    }, headers);
    call.catch(() => {}); // the socket is dropped under it
    await running;

    const started = Date.now();
    await handle.close();
    handle = undefined;
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('serves /mcp only: the SSE endpoints are gone', async () => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    const sse = await fetch(`http://127.0.0.1:${handle.port}/sse`);
    expect(sse.status).toBe(404);
    const messages = await post('/messages?sessionId=x', toolsList());
    expect(messages.status).toBe(404);
  });

  it('refuses a request whose Host header is not loopback', async () => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1', port: handle!.port, path: '/mcp', method: 'POST',
          headers: { host: 'rebound.example', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        },
        res => { res.resume(); resolve(res.statusCode ?? 0); },
      );
      req.on('error', reject);
      req.end(JSON.stringify(toolsList()));
    });
    expect(status).toBe(403);
  });

  it('accepts a 1 MB body and refuses one above 4 MiB', async () => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    const fits = await post('/mcp', toolsList(1_000_000));
    expect(fits.status).toBe(200);
    await fits.text();
    const tooLarge = await post('/mcp', toolsList(4 * 1024 * 1024));
    expect(tooLarge.status).toBe(413);
  });

  it('rejects with EADDRINUSE when the port is taken', async () => {
    handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    await expect(createHttpServer({ host: '127.0.0.1', port: handle.port }))
      .rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});
