// The outbox: every write the app makes (logged sets, drafts, soreness,
// feedback) is saved on the phone first and sent to the server in the
// background, in order, until it gets through. A weak or missing signal never
// blocks logging; the writes catch up when the signal returns.
//
// Every endpoint behind it is an upsert (sets by set number, feedback by
// session + muscle group, drafts by exercise), so sending a write twice, for
// example after a timeout whose request did reach the server, is harmless.

import { isTransientError, postJSON } from "@/lib/api";
import type { Write, WriteKind } from "./applyWrite";

export interface OutboxEntry {
  id: string;
  write: Write;
  /** Entries with the same key replace each other; null never coalesces. */
  key: string | null;
  createdAt: number;
  attempts: number;
}

export interface OutboxState {
  pending: number;
  syncing: boolean;
  /** The last send failed for lack of a usable connection. */
  offline: boolean;
  /** Writes the server refused (4xx); they are dropped, not retried. */
  rejected: number;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const ENDPOINTS: Record<WriteKind, string> = {
  sets: "/api/sets/save",
  draft: "/api/sets/draft",
  soreness: "/api/feedback/soreness",
  feedback: "/api/feedback/muscle-group",
};

const STORAGE_KEY = "workout_outbox_v1";
const REJECTED_KEY = "workout_outbox_rejected_v1";
export const SEND_TIMEOUT_MS = 12_000;
const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 30_000;

/**
 * Coalescing key. Drafts, soreness and feedback are last-write-wins upserts,
 * so only the newest of each needs sending. Logged sets always send in order.
 */
function keyFor(write: Write): string | null {
  switch (write.kind) {
    case "sets":
      return null;
    case "draft":
      return `draft:${write.body.session_id}:${write.body.workout_exercise_id}`;
    case "soreness":
      return `soreness:${write.body.session_id}:${write.body.muscle_group}`;
    case "feedback":
      return `feedback:${write.body.session_id}:${write.body.muscle_group}`;
  }
}

export type SendFn = (write: Write) => Promise<unknown>;

export const sendWrite: SendFn = (write) =>
  postJSON(ENDPOINTS[write.kind], write.body, SEND_TIMEOUT_MS);

interface OutboxOptions {
  storage: KeyValueStore | null;
  send?: SendFn;
  now?: () => number;
  isOnline?: () => boolean;
  /** Runs a flush exclusively across tabs (navigator.locks when available). */
  withLock?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export class Outbox {
  private entries: OutboxEntry[];
  private rejected: number;
  private syncing = false;
  private offline = false;
  private flushing: Promise<boolean> | null = null;
  private listeners = new Set<() => void>();
  private syncedListeners = new Set<(entries: OutboxEntry[]) => void>();
  private snapshot: OutboxState;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private counter = 0;
  private readonly send: SendFn;
  private readonly now: () => number;
  private readonly isOnline: () => boolean;
  private readonly withLock: <T>(fn: () => Promise<T>) => Promise<T>;

  constructor(private readonly options: OutboxOptions) {
    this.send = options.send ?? sendWrite;
    this.now = options.now ?? Date.now;
    this.isOnline = options.isOnline ?? (() => true);
    this.withLock = options.withLock ?? ((fn) => fn());
    this.entries = this.load();
    this.rejected = Number(this.read(REJECTED_KEY) ?? 0) || 0;
    this.snapshot = this.computeState();
  }

  // --- persistence -------------------------------------------------------

  private read(key: string): string | null {
    try {
      return this.options.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): void {
    try {
      this.options.storage?.setItem(key, value);
    } catch {
      // Storage full or unavailable: the queue still lives in memory.
    }
  }

  private load(): OutboxEntry[] {
    const raw = this.read(STORAGE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as OutboxEntry[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** Re-read the queue from storage (another tab may have changed it). */
  private reload(): void {
    if (this.options.storage) this.entries = this.load();
  }

  private persist(): void {
    this.write(STORAGE_KEY, JSON.stringify(this.entries));
    this.write(REJECTED_KEY, String(this.rejected));
  }

  // --- state -------------------------------------------------------------

  private computeState(): OutboxState {
    return {
      pending: this.entries.length,
      syncing: this.syncing,
      offline: this.offline,
      rejected: this.rejected,
    };
  }

  private notify(): void {
    const next = this.computeState();
    const prev = this.snapshot;
    if (
      next.pending !== prev.pending ||
      next.syncing !== prev.syncing ||
      next.offline !== prev.offline ||
      next.rejected !== prev.rejected
    ) {
      this.snapshot = next;
      for (const listener of this.listeners) listener();
    }
  }

  getState = (): OutboxState => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called after each flush with the entries that reached the server. */
  onSynced(listener: (entries: OutboxEntry[]) => void): () => void {
    this.syncedListeners.add(listener);
    return () => this.syncedListeners.delete(listener);
  }

  pending(sessionId?: number): Write[] {
    return this.entries
      .filter((entry) => sessionId === undefined || entry.write.body.session_id === sessionId)
      .map((entry) => entry.write);
  }

  clearRejected(): void {
    this.rejected = 0;
    this.persist();
    this.notify();
  }

  // --- queueing and sending ----------------------------------------------

  enqueue(write: Write): void {
    this.reload();
    const key = keyFor(write);
    if (key !== null) this.entries = this.entries.filter((entry) => entry.key !== key);
    this.entries.push({
      id: `${this.now().toString(36)}-${(this.counter++).toString(36)}`,
      write,
      key,
      createdAt: this.now(),
      attempts: 0,
    });
    this.persist();
    this.notify();
    void this.flush();
  }

  /**
   * Send everything queued, oldest first. Resolves true once the queue is
   * empty, false if it stopped on a connection or server problem (a retry is
   * then scheduled). Concurrent calls share one run.
   */
  flush(): Promise<boolean> {
    if (!this.flushing) {
      this.flushing = this.withLock(() => this.run()).finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async run(): Promise<boolean> {
    this.reload();
    if (!this.entries.length) {
      this.offline = false;
      this.notify();
      return true;
    }
    if (!this.isOnline()) {
      this.offline = true;
      this.notify();
      this.scheduleRetry();
      return false;
    }

    this.syncing = true;
    this.notify();
    const synced: OutboxEntry[] = [];
    let ok = true;
    try {
      while (this.entries.length) {
        const entry = this.entries[0];
        try {
          await this.send(entry.write);
          synced.push(entry);
        } catch (error) {
          if (isTransientError(error)) {
            this.reload();
            const current = this.entries.find((candidate) => candidate.id === entry.id);
            if (current) current.attempts += 1;
            this.offline = true;
            ok = false;
            break;
          }
          // The server refused it (bad request, session gone): retrying
          // cannot help, and it must not hold up the writes behind it.
          this.rejected += 1;
        }
        this.reload();
        this.entries = this.entries.filter((candidate) => candidate.id !== entry.id);
        this.persist();
        this.notify();
      }
    } finally {
      this.persist();
      this.syncing = false;
      if (ok) {
        this.offline = false;
        this.failures = 0;
      }
      this.notify();
    }

    if (synced.length) {
      for (const listener of this.syncedListeners) listener(synced);
    }
    if (!ok) this.scheduleRetry();
    return ok && this.entries.length === 0;
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay = Math.min(RETRY_BASE_MS * 2 ** this.failures, RETRY_MAX_MS);
    this.failures += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  /** Retry now (signal came back, app reopened): resets the backoff. */
  nudge(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.failures = 0;
    void this.flush();
  }
}

// --- the app's single outbox ---------------------------------------------

let instance: Outbox | null = null;

function browserLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return locks ? (locks.request("workout-outbox", fn) as Promise<T>) : fn();
}

export function getOutbox(): Outbox {
  if (instance) return instance;
  const browser = typeof window !== "undefined";
  instance = new Outbox({
    storage: browser ? window.localStorage : null,
    isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
    withLock: browser ? browserLock : undefined,
  });
  if (browser) {
    const outbox = instance;
    window.addEventListener("online", () => outbox.nudge());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") outbox.nudge();
    });
    // Another tab queued or sent something.
    window.addEventListener("storage", (event) => {
      if (event.key === STORAGE_KEY) outbox.nudge();
    });
    outbox.nudge();
  }
  return instance;
}
