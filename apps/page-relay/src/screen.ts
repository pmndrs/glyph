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

interface Waiting {
  socket: WebSocket;
  again: boolean;
  readonly frame: string;
  readonly settle: (answer: Answer | Problem) => void;
}

/**
 * One session: the open pages that gave its name, and the requests waiting on them. It keeps nothing else and writes
 * nothing down; a session is there while a page is. The sockets sleep with the object.
 */
export class Screen extends DurableObject<Env> {
  readonly #waiting = new Map<string, Waiting>();
  readonly #arrivals = new Set<() => void>();
  #sent: number[] = [];
  #count = 0;
  #left = -Infinity;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  #pages(): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
  }
  /** The page its person used last, which is the one that answers. */
  #page(): WebSocket | undefined {
    return this.#pages().sort((a, b) => Number(b.deserializeAttachment()) - Number(a.deserializeAttachment()))[0];
  }
  #arrival(within: number): Promise<void> {
    return new Promise((arrived) => {
      this.#arrivals.add(arrived);
      setTimeout(arrived, within);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response('expected a WebSocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(Date.now());
    for (const arrived of this.#arrivals) arrived();
    this.#arrivals.clear();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > LARGEST) return socket.close(1009, 'too large');
    let message: { t?: unknown; id?: unknown; status?: unknown; type?: unknown; body?: unknown; base64?: unknown };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return socket.close(1007, 'not JSON');
    }
    if (typeof message !== 'object' || message === null) return socket.close(1007, 'not a message');
    if (message.t === 'active') return socket.serializeAttachment(Date.now());
    if (message.t !== 'res') {
      // What one page says to the others on its session is passed on unread.
      for (const other of this.#pages()) if (other !== socket) other.send(raw);
      return;
    }
    const waiting = this.#waiting.get(String(message.id));
    if (waiting === undefined || waiting.socket !== socket) return;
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

  /** Sends one request to every page on the session, and gives back what the one used last answers. */
  async forward(ask: Ask, hold: boolean): Promise<Answer | Problem> {
    const now = Date.now();
    this.#sent = this.#sent.filter((at) => at > now - 60_000);
    if (this.#sent.length >= PER_SESSION) return 'too_many';
    this.#sent.push(now);
    if (this.#page() === undefined) {
      if (hold) await this.#arrival(LONGEST_WAIT);
      else if (this.#left > now - 15_000) await this.#arrival(RETURNING);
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
      for (const one of this.#pages())
        one.send(one === page ? frame.replace('"answer":false', '"answer":true') : frame);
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
