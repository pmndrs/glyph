import { DurableObject } from 'cloudflare:workers';

/** A request as it came, for the page to answer. The relay reads none of it. */
export interface Ask {
  readonly method: string;
  /** The address the agent used, up to and without the path: the page builds the addresses it gives back on it. */
  readonly base: string;
  readonly path: string;
  readonly query: string;
  readonly accept: string;
  readonly type: string;
  readonly body: string;
}
/** The page's answer, sent on as it is. */
export interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string;
  /** The body is bytes, written in base64. */
  readonly base64?: boolean;
}
export type Problem = 'not_open' | 'timed_out' | 'too_many';
export interface Env {
  readonly SCREEN: DurableObjectNamespace<Screen>;
  readonly LIMITER: DurableObjectNamespace<Limiter>;
  readonly ASSETS?: Fetcher;
  /** JSON: each site's name, and the origins its pages may connect from. */
  readonly SITES: string;
}

/** The most one message from a page may weigh: a picture of the screen fits, little more does. */
const LARGEST = 1_500_000;
/** How long a request waits for a page that is reloading. */
const RETURNING = 12_000;
/** How long a request that asks to wait for a page is held. */
const LONGEST_WAIT = 23_000;
/** How long a request may take in all, waiting included. */
const PATIENCE = 24_000;
/** Requests one session may be sent in a minute. */
const PER_SESSION = 240;
/** How long the last state remains available after its last update. */
const RETENTION = 7 * 24 * 60 * 60 * 1000;

interface Connection {
  readonly touched: number;
  /** null while a page is applying the stored snapshot. Numeric attachments are from the older protocol. */
  readonly revision: number | null;
}
interface PageMessage {
  t?: unknown;
  id?: unknown;
  status?: unknown;
  type?: unknown;
  body?: unknown;
  base64?: unknown;
  revision?: unknown;
  state?: unknown;
}

interface Snapshot {
  readonly revision: number;
  readonly state?: string;
}
const EMPTY: Snapshot = { revision: 0 };
const connection = (socket: WebSocket): Connection | number => socket.deserializeAttachment() as Connection | number;

interface Waiting {
  socket: WebSocket;
  again: boolean;
  readonly frame: string;
  readonly settle: (answer: Answer | Problem) => void;
}

/**
 * One session: its durable snapshot, the pages that have restored it, and their outstanding requests.
 * The snapshot is opaque to the relay. Only a restored page may publish a new one.
 */
export class Screen extends DurableObject<Env> {
  readonly #waiting = new Map<string, Waiting>();
  readonly #arrivals = new Set<() => void>();
  #sent: number[] = [];
  #count = 0;
  #left = -Infinity;
  #snapshot?: Snapshot;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  #open(): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
  }
  #stored(): Snapshot {
    if (this.#snapshot !== undefined) return this.#snapshot;
    const sql = this.ctx.storage.sql;
    const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'snapshot'").toArray();
    const rows =
      exists.length === 0
        ? []
        : sql.exec<{ revision: number; state: string }>('SELECT revision, state FROM snapshot WHERE id = 1').toArray();
    return (this.#snapshot = rows[0] ?? EMPTY);
  }
  #restore(socket: WebSocket, touched: number): void {
    socket.serializeAttachment({ touched, revision: null } satisfies Connection);
    socket.send(JSON.stringify({ t: 'restore', ...this.#stored() }));
  }
  #ready(): void {
    for (const arrived of this.#arrivals) arrived();
    this.#arrivals.clear();
  }
  /** The page its person used last, among the pages that have finished restoring. */
  #page(): WebSocket | undefined {
    const revision = this.#stored().revision;
    return this.#open()
      .flatMap((socket) => {
        const at = connection(socket);
        if (typeof at === 'number') return revision === 0 ? [{ socket, touched: at }] : [];
        return at.revision === revision ? [{ socket, touched: at.touched }] : [];
      })
      .sort((a, b) => b.touched - a.touched)[0]?.socket;
  }
  async #save(socket: WebSocket, at: Connection, state: string): Promise<void> {
    const current = this.#stored();
    if (state === current.state) return;
    const parsed: unknown = JSON.parse(state);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('used' in parsed) ||
      parsed.used !== true ||
      !('at' in parsed) ||
      typeof parsed.at !== 'object' ||
      parsed.at === null ||
      !('place' in parsed.at) ||
      (parsed.at.place !== null && typeof parsed.at.place !== 'string') ||
      !('framework' in parsed.at) ||
      typeof parsed.at.framework !== 'string' ||
      !('changes' in parsed.at) ||
      typeof parsed.at.changes !== 'object' ||
      parsed.at.changes === null
    )
      throw new Error('Invalid session snapshot');
    const snapshot = { revision: current.revision + 1, state };
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY, revision INTEGER, state TEXT)');
    sql.exec(
      'INSERT OR REPLACE INTO snapshot (id, revision, state) VALUES (1, ?, ?)',
      snapshot.revision,
      snapshot.state,
    );
    this.#snapshot = snapshot;
    socket.serializeAttachment({ ...at, revision: snapshot.revision } satisfies Connection);
    for (const peer of this.#open()) {
      const other = connection(peer);
      if (peer !== socket && typeof other !== 'number') this.#restore(peer, other.touched);
    }
    await this.ctx.storage.setAlarm(Date.now() + RETENTION);
  }
  override async alarm(): Promise<void> {
    if (this.#open().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + RETENTION);
      return;
    }
    await this.ctx.storage.deleteAll();
    this.#snapshot = EMPTY;
  }
  #arrival(within: number): Promise<void> {
    return new Promise((arrived) => {
      const done = (): void => {
        clearTimeout(timer);
        this.#arrivals.delete(done);
        arrived();
      };
      const timer = setTimeout(done, within);
      this.#arrivals.add(done);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response('expected a WebSocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    if (new URL(request.url).searchParams.get('v') === '2') this.#restore(server, Date.now());
    else {
      server.serializeAttachment(Date.now());
      this.#ready();
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > LARGEST) return socket.close(1009, 'too large');
    let message: PageMessage;
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return socket.close(1007, 'not JSON');
    }
    if (typeof message !== 'object' || message === null) return socket.close(1007, 'not a message');
    const at = connection(socket);
    if (message.t === 'active')
      return socket.serializeAttachment(typeof at === 'number' ? Date.now() : { ...at, touched: Date.now() });
    if (message.t === 'ready') return this.#acknowledgeRestore(socket, at, message.revision);
    if (message.t === 'res') return this.#answer(socket, at, message);
    if (message.t === 'state' && typeof at !== 'number') {
      if (typeof message.state === 'string') await this.#publish(socket, at, message.state);
      return;
    }
    // Old pages can still share state amongst themselves before a durable page joins.
    if (typeof at === 'number' && this.#stored().revision === 0)
      for (const other of this.#open()) if (other !== socket && typeof connection(other) === 'number') other.send(raw);
  }

  #acknowledgeRestore(socket: WebSocket, at: Connection | number, revision: unknown): void {
    if (typeof at === 'number') return;
    const current = this.#stored();
    if (revision !== current.revision) return this.#restore(socket, at.touched);
    socket.serializeAttachment({ ...at, revision: current.revision } satisfies Connection);
    this.#ready();
  }

  async #publish(socket: WebSocket, at: Connection, state: string): Promise<void> {
    if (this.#waiting.size !== 0 || this.#page() !== socket) return;
    try {
      await this.#save(socket, at, state);
    } catch {
      socket.close(1011, 'Could not save this scene');
    }
  }

  async #answer(socket: WebSocket, at: Connection | number, message: PageMessage): Promise<void> {
    const waiting = this.#waiting.get(String(message.id));
    if (waiting === undefined || waiting.socket !== socket) return;
    if (typeof at !== 'number' && typeof message.state === 'string') {
      if (at.revision !== this.#stored().revision) {
        waiting.settle('timed_out');
        return;
      }
      try {
        await this.#save(socket, at, message.state);
      } catch {
        waiting.settle({
          status: 503,
          type: 'text/plain; charset=utf-8',
          body: 'The page answered, but its session state could not be saved. Reopen the live guide to verify the scene.',
        });
        return;
      }
    }
    waiting.settle({
      status:
        typeof message.status === 'number' && message.status >= 200 && message.status < 600 ? message.status : 502,
      type: typeof message.type === 'string' ? message.type : 'text/plain; charset=utf-8',
      body: typeof message.body === 'string' ? message.body : '',
      ...(message.base64 === true ? { base64: true } : {}),
    });
  }

  override async webSocketClose(socket: WebSocket, code?: number): Promise<void> {
    // The page has said goodbye; saying it back is what lets its side finish at once rather than wait.
    try {
      socket.close(code === undefined || code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed from this side.
    }
    this.#left = Date.now();
    if (this.#stored().state !== undefined && this.#open().length === 0)
      await this.ctx.storage.setAlarm(Date.now() + RETENTION);
    const cut = [...this.#waiting.values()].filter((waiting) => waiting.socket === socket);
    if (cut.length === 0) return;
    // A page that reloads while it works comes back as it was, so what it was asked is asked once more.
    if (this.#page() === undefined) await this.#arrival(RETURNING);
    const page = this.#page();
    for (const waiting of cut) {
      if (page === undefined || waiting.again) waiting.settle('not_open');
      else {
        waiting.again = true;
        waiting.socket = page;
        page.send(waiting.frame.replace('"answer":false', '"answer":true'));
      }
    }
  }
  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.webSocketClose(socket);
  }

  /** Serializes requests against the same session state and sends each to its current page. */
  async forward(ask: Ask, hold: boolean): Promise<Answer | Problem> {
    const now = Date.now();
    this.#sent = this.#sent.filter((at) => at > now - 60_000);
    if (this.#sent.length >= PER_SESSION) return 'too_many';
    this.#sent.push(now);
    const result = this.#queue.then(() => this.#forward(ask, hold, now));
    this.#queue = result.catch(() => undefined);
    return result;
  }
  async #forward(ask: Ask, hold: boolean, now: number): Promise<Answer | Problem> {
    if (Date.now() - now > PATIENCE) return 'timed_out';
    if (this.#page() === undefined) {
      if (hold) await this.#arrival(LONGEST_WAIT);
      else if (this.#open().length > 0 || this.#left > now - 15_000) await this.#arrival(RETURNING);
    }
    const page = this.#page();
    if (page === undefined) return 'not_open';
    const id = String((this.#count += 1));
    const frame = JSON.stringify({ t: 'req', id, answer: false, ...ask });
    return new Promise((settle) => {
      const over = setTimeout(
        () => {
          if (this.#waiting.delete(id)) settle('timed_out');
        },
        Math.max(1000, now + PATIENCE - Date.now()),
      );
      this.#waiting.set(id, {
        socket: page,
        again: false,
        frame,
        settle: (answer) => {
          clearTimeout(over);
          this.#waiting.delete(id);
          settle(answer);
        },
      });
      page.send(frame.replace('"answer":false', '"answer":true'));
      if (typeof connection(page) === 'number')
        for (const other of this.#open())
          if (other !== page && typeof connection(other) === 'number') other.send(frame);
    });
  }
}

/** Calls one address may make in a minute, to any session. */
const PER_ADDRESS = 600;

/** Counts what one address has asked lately. There is one per address, and it remembers nothing else. */
export class Limiter extends DurableObject<Env> {
  #calls: number[] = [];

  /** Counts one more call, or says in how many seconds there is room for it. */
  take(): number | undefined {
    const now = Date.now();
    this.#calls = this.#calls.filter((at) => at > now - 60_000);
    if (this.#calls.length >= PER_ADDRESS) return Math.ceil((this.#calls[0]! + 60_000 - now) / 1000);
    this.#calls.push(now);
    return undefined;
  }
}
