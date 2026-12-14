import { AsyncLocalStorage } from 'node:async_hooks';
import type { FileChange, Store } from './store.ts';

const MAX_STEPS = 100;

export type HistoryResult = 'applied' | 'empty' | 'conflict';

interface Request {
  step: FileChange[] | null;
}

/** Undo and redo for changes made through the API; one request is one step */
export class History {
  private readonly undoSteps: FileChange[][] = [];
  private readonly redoSteps: FileChange[][] = [];
  private readonly request = new AsyncLocalStorage<Request>();
  private queue: Promise<unknown> = Promise.resolve();

  track<T>(fn: () => Promise<T>): Promise<T> {
    return this.request.run({ step: null }, fn);
  }

  /** work a request starts but does not own, such as a scan: its commits stay out of the request's step */
  untracked<T>(fn: () => Promise<T>): Promise<T> {
    return this.request.exit(fn);
  }

  // called by Store after every commit; commits outside track (the CLI, tests) are not undoable
  record(changes: readonly FileChange[]): void {
    const request = this.request.getStore();
    if (request === undefined) return;
    if (request.step === null) {
      request.step = [];
      this.undoSteps.push(request.step);
      if (this.undoSteps.length > MAX_STEPS) this.undoSteps.shift();
      this.redoSteps.length = 0;
    }
    for (const change of changes) {
      const earlier = request.step.find(item => item.file === change.file);
      if (earlier === undefined) request.step.push({ ...change });
      else earlier.after = change.after;
    }
  }

  undo(store: Store): Promise<HistoryResult> {
    return this.serially(() => this.move(store, this.undoSteps, this.redoSteps, 'back'));
  }

  redo(store: Store): Promise<HistoryResult> {
    return this.serially(() => this.move(store, this.redoSteps, this.undoSteps, 'forward'));
  }

  private serially(fn: () => Promise<HistoryResult>): Promise<HistoryResult> {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // a step whose files were changed since cannot be applied any more and is dropped
  private async move(store: Store, from: FileChange[][], to: FileChange[][], direction: 'back' | 'forward'): Promise<HistoryResult> {
    const step = from.pop();
    if (step === undefined) return 'empty';
    let applied: boolean;
    try {
      applied = await store.restore(step, direction);
    } catch (error) {
      from.push(step);
      throw error;
    }
    if (!applied) return 'conflict';
    to.push(step);
    return 'applied';
  }
}
