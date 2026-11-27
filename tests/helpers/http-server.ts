// Local HTTP server for download tests. No test ever reaches the internet.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ServerSwitches {
  /** Honour Range requests (default true). */
  honourRange: boolean;
  /** Stop sending (but keep the socket open) after this many bytes of the body. */
  stallAfter: number | null;
  /** Destroy the connection after this many bytes of the body. */
  dropAfter: number | null;
  /** Announce a Content-Length different from the real one. */
  wrongLength: boolean;
}

export interface RecordedRequest {
  method: string;
  url: string;
  range: string | undefined;
  headers: IncomingMessage['headers'];
}

export interface FixtureServer {
  url(path: string): string;
  readonly requests: RecordedRequest[];
  /** Serve `body` at `path`. */
  file(path: string, body: Buffer): void;
  set(switches: Partial<ServerSwitches>): void;
  close(): Promise<void>;
}

/**
 * Routes: any path registered with `file()`; `/redirect/<n>/<path>` redirects n times then
 * serves <path>; `/loop` redirects to itself; `/status/<code>` answers with that code.
 */
export async function httpFixtureServer(): Promise<FixtureServer> {
  const files = new Map<string, Buffer>();
  const requests: RecordedRequest[] = [];
  const switches: ServerSwitches = {
    honourRange: true,
    stallAfter: null,
    dropAfter: null,
    wrongLength: false,
  };

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    requests.push({
      method: req.method ?? 'GET',
      url,
      range: req.headers.range,
      headers: req.headers,
    });
    const redirect = /^\/redirect\/(\d+)(\/.*)$/.exec(url);
    if (redirect) {
      const n = Number(redirect[1]);
      const rest = redirect[2] ?? '/';
      res.writeHead(302, { Location: n <= 1 ? rest : `/redirect/${n - 1}${rest}` });
      res.end();
      return;
    }
    if (url === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      res.end();
      return;
    }
    const status = /^\/status\/(\d{3})$/.exec(url);
    if (status) {
      res.writeHead(Number(status[1]));
      res.end('error');
      return;
    }
    const body = files.get(url);
    if (!body) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    let start = 0;
    let code = 200;
    const headers: Record<string, string | number> = { 'Content-Type': 'application/octet-stream' };
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    if (range && switches.honourRange) {
      start = Number(range[1]);
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    }
    const slice = body.subarray(start);
    headers['Content-Length'] = switches.wrongLength ? slice.length + 100 : slice.length;
    if (switches.honourRange) headers['Accept-Ranges'] = 'bytes';
    res.writeHead(code, headers);
    const limit = switches.stallAfter ?? switches.dropAfter;
    if (limit !== null && limit < slice.length) {
      res.write(slice.subarray(0, limit));
      if (switches.dropAfter !== null) setTimeout(() => res.destroy(), 10);
      return;
    }
    res.end(slice);
  };

  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (path) => `http://127.0.0.1:${port}${path}`,
    requests,
    file: (path, body) => {
      files.set(path, body);
    },
    set: (s) => {
      Object.assign(switches, s);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
