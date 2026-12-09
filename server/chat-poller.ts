import type { ChatDirect, ChatDirects } from '../shared/model.ts';
import type { ChatFetch, ChatSpace } from './chat.ts';
import { fetchChatDirects } from './chat.ts';

export interface ChatPollerOptions {
  /** the chat as the settings are now; null — not connected */
  connect: () => Promise<{ space: ChatSpace; fetch: ChatFetch } | null>;
  pollMs: number;
  /** the conversations or the error changed */
  onChange: () => void;
  now?: () => Date;
  /** the wait for the chat's rate limit; tests give a stub */
  sleep?: (ms: number) => Promise<void>;
}

export interface ChatPoller {
  /** polls now and every pollMs */
  start(): void;
  /** polls at once; a poll already running is shared */
  refresh(): Promise<ChatDirects>;
  current(): ChatDirects;
  close(): void;
}

const key = (directs: readonly ChatDirect[]): string => directs.map(d => `${d.roomId} ${d.lastAt ?? ''}`).join('\n');

/** the list of the user's direct conversations, for «new messages» marks in the window; messages themselves are read only by the CLI */
export function createChatPoller(opts: ChatPollerOptions): ChatPoller {
  const now = opts.now ?? (() => new Date());
  let current: ChatDirects = { origin: null, directs: [], checkedAt: null, error: null };
  let running: Promise<ChatDirects> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const settle = (next: ChatDirects): ChatDirects => {
    const changed = next.origin !== current.origin || next.error !== current.error || key(next.directs) !== key(current.directs);
    current = next;
    if (changed && !closed) opts.onChange();
    return current;
  };

  const poll = async (): Promise<ChatDirects> => {
    try {
      const chat = await opts.connect();
      if (chat === null) return settle({ origin: null, directs: [], checkedAt: null, error: null });
      const directs = await fetchChatDirects(chat.space, chat.fetch, { sleep: opts.sleep });
      return settle({ origin: chat.space.origin, directs, checkedAt: now().toISOString(), error: null });
    } catch (error) {
      return settle({ ...current, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const refresh = (): Promise<ChatDirects> => {
    running ??= poll().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    start() {
      if (closed || timer !== undefined) return;
      void refresh();
      timer = setInterval(() => void refresh(), opts.pollMs);
      timer.unref();
    },
    refresh,
    current: () => current,
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
