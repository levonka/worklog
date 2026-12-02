import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { HttpError, sendJson, STATUS_NOT_FOUND } from './http.ts';
import type { Store } from './store.ts';

const STATUS_FORBIDDEN = 403;
const ALLOWED_FETCH_SITES = ['same-origin', 'none'];
const BROWSER_CACHE_SECONDS = 3600;
const CALL_ID = /^[a-z0-9]+$/;
const FRAME_FILE = /^[a-z0-9]+\.jpg$/;

/** a frame of a call for the window: only a file the call lists, only from its own folder */
export async function serveCallFrame(req: IncomingMessage, res: ServerResponse, query: URLSearchParams, store: Store): Promise<void> {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && !ALLOWED_FETCH_SITES.includes(String(site))) throw new HttpError(STATUS_FORBIDDEN, 'Кадры доступны только самому Worklog');
  const callId = query.get('call') ?? '';
  const file = query.get('file') ?? '';
  const call = CALL_ID.test(callId) && FRAME_FILE.test(file) ? (await store.read()).calls.find(c => c.id === callId) : undefined;
  const bytes = call?.frames.some(f => f.file === file) ? await readFile(path.join(store.callFramesDir(callId), file)).catch(() => null) : null;
  if (bytes === null) {
    sendJson(res, STATUS_NOT_FOUND, { error: 'Кадр не найден' });
    return;
  }
  res
    .writeHead(200, {
      'content-type': 'image/jpeg',
      'cache-control': `max-age=${BROWSER_CACHE_SECONDS}`,
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    })
    .end(bytes);
}
