import type { ServerResponse } from 'node:http';

interface Client {
  res: ServerResponse;
  sessionId: string;
}

/** Server-sent events: tells each signed-in tab when something it can see has changed. */
export class Hub {
  private clients = new Map<number, Set<Client>>();
  private pending = new Map<number, NodeJS.Timeout>();
  private heartbeat: NodeJS.Timeout;

  constructor(private cursor: () => number) {
    this.heartbeat = setInterval(() => {
      for (const set of this.clients.values()) for (const c of set) c.res.write(': ping\n\n');
    }, 25_000);
    this.heartbeat.unref();
  }

  add(userId: number, sessionId: string, res: ServerResponse): () => void {
    const client = { res, sessionId };
    const set = this.clients.get(userId) ?? new Set<Client>();
    set.add(client);
    this.clients.set(userId, set);
    return () => {
      set.delete(client);
      if (!set.size) this.clients.delete(userId);
    };
  }

  /** Coalesces bursts of changes into one event per user. */
  notify(userIds: Iterable<number>): void {
    for (const id of userIds) {
      if (!this.clients.has(id) || this.pending.has(id)) continue;
      this.pending.set(
        id,
        setTimeout(() => {
          this.pending.delete(id);
          const data = JSON.stringify({ rev: this.cursor() });
          for (const c of this.clients.get(id) ?? []) c.res.write(`event: changed\ndata: ${data}\n\n`);
        }, 120),
      );
    }
  }

  send(userId: number, event: string, data: unknown): void {
    for (const c of this.clients.get(userId) ?? []) c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  closeSession(sessionId: string): void {
    for (const set of this.clients.values()) {
      for (const c of set) {
        if (c.sessionId !== sessionId) continue;
        c.res.write('event: signed-out\ndata: {}\n\n');
        c.res.end();
      }
    }
  }

  closeUser(userId: number): void {
    for (const c of this.clients.get(userId) ?? []) {
      c.res.write('event: signed-out\ndata: {}\n\n');
      c.res.end();
    }
  }

  stop(): void {
    clearInterval(this.heartbeat);
    for (const set of this.clients.values()) for (const c of set) c.res.end();
    this.clients.clear();
  }
}
