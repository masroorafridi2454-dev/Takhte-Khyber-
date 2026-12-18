import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { applyMove, createGame } from '../src/engine/gameState';
import { buildGame, validateForMatch, parsePositionLike } from '../src/engine/position';
import type { GameState, Side } from '../src/engine/types';
import { CODE_ALPHABET, CODE_LENGTH, isCode, parseMove, type ClientMsg, type Role, type ServerMsg } from '../src/online/protocol';

/**
 * Authoritative game server. It holds each match, checks every move with the real rules engine
 * (the same code the browser uses) and tells both players the resulting position.
 */
interface Room {
  code: string;
  state: GameState;
  start: { position: ReturnType<typeof parsePositionLike>; first: Side } | null;
  seats: Record<Side, string | null>;
  everSeated: Record<Side, boolean>;
  resigned: Side | null;
  rematch: Record<Side, boolean>;
  touched: number;
}

interface Conn { ws: WebSocket; room: Room | null; role: Role | null; alive: boolean; budget: number; stamp: number }

export interface ServerOptions {
  port?: number;
  staticDir?: string;
  maxRooms?: number;
  idleMs?: number;
  /** comma separated origins allowed to open a WebSocket; empty = any */
  allowedOrigins?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.txt': 'text/plain',
};

export function startServer(opts: ServerOptions = {}): Promise<{ server: Server; port: number; rooms: Map<string, Room>; close: () => Promise<void> }> {
  const staticDir = resolve(opts.staticDir ?? 'dist');
  const maxRooms = opts.maxRooms ?? 1000;
  const idleMs = opts.idleMs ?? 6 * 60 * 60 * 1000;
  const origins = (opts.allowedOrigins ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const rooms = new Map<string, Room>();
  const conns = new Map<WebSocket, Conn>();

  const send = (ws: WebSocket, m: ServerMsg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const other = (s: Side): Side => (s === 'W' ? 'B' : 'W');

  const connectedSeats = (room: Room): Record<Side, boolean> => {
    const c: Record<Side, boolean> = { W: false, B: false };
    for (const k of conns.values()) if (k.room === room && (k.role === 'W' || k.role === 'B')) c[k.role] = true;
    return c;
  };
  const broadcast = (room: Room) => {
    const connected = connectedSeats(room);
    const spectators = [...conns.values()].filter((k) => k.room === room && k.role === 'spectator').length;
    const msg: ServerMsg = {
      t: 'state', state: room.state, connected, resigned: room.resigned, rematch: room.rematch, spectators,
      full: room.everSeated.W && room.everSeated.B,
    };
    for (const k of conns.values()) if (k.room === room) send(k.ws, msg);
  };

  const newCode = (): string | null => {
    for (let tries = 0; tries < 50; tries++) {
      const bytes = randomBytes(CODE_LENGTH);
      const code = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
      if (!rooms.has(code)) return code;
    }
    return null;
  };
  const token = () => randomBytes(16).toString('hex');

  function handle(c: Conn, msg: ClientMsg) {
    const { ws } = c;
    const fail = (message: string) => send(ws, { t: 'error', message });

    if (msg.t === 'create') {
      if (c.room) return fail('You are already in a game.');
      if (rooms.size >= maxRooms) return fail('The server is full. Try again later.');
      let state = createGame();
      let start: Room['start'] = null;
      if (msg.position !== undefined) {
        const pos = parsePositionLike(msg.position);
        const first: Side = msg.first === 'B' ? 'B' : 'W';
        if (!pos || validateForMatch(pos).length) return fail('That custom setup is not valid.');
        state = buildGame(pos, first);
        start = { position: pos, first };
      }
      const code = newCode();
      if (!code) return fail('Could not create a room. Try again.');
      const color: Side = msg.color === 'random' ? (randomBytes(1)[0] % 2 ? 'W' : 'B') : msg.color === 'B' ? 'B' : 'W';
      const t = token();
      const room: Room = {
        code, state, start, seats: { W: null, B: null, [color]: t } as Record<Side, string | null>,
        everSeated: { W: color === 'W', B: color === 'B' }, resigned: null, rematch: { W: false, B: false }, touched: Date.now(),
      };
      rooms.set(code, room);
      c.room = room;
      c.role = color;
      send(ws, { t: 'joined', code, token: t, role: color });
      broadcast(room);
      return;
    }

    if (msg.t === 'join') {
      if (c.room) return fail('You are already in a game.');
      if (!isCode(msg.code)) return fail('That room code is not valid.');
      const room = rooms.get(msg.code);
      if (!room) return fail('No game with that code. It may have ended.');
      let role: Role = 'spectator';
      let t: string | null = null;
      if (typeof msg.token === 'string' && msg.token) {
        const seat = (['W', 'B'] as const).find((s) => room.seats[s] === msg.token);
        if (seat) { role = seat; t = msg.token; }
      }
      if (role === 'spectator') {
        const free = (['W', 'B'] as const).find((s) => room.seats[s] === null);
        if (free) { role = free; t = token(); room.seats[free] = t; room.everSeated[free] = true; }
      }
      room.touched = Date.now();
      c.room = room;
      c.role = role;
      send(ws, { t: 'joined', code: room.code, token: t, role });
      broadcast(room);
      return;
    }

    const room = c.room;
    if (!room || !c.role) return fail('Join a game first.');
    room.touched = Date.now();

    if (msg.t === 'move') {
      if (c.role === 'spectator') return fail('Spectators cannot move.');
      if (room.resigned || room.state.winner) return fail('This game is over.');
      if (!room.everSeated.W || !room.everSeated.B) return fail('Wait for your opponent to join.');
      if (room.state.turn !== c.role) return fail('It is not your turn.');
      const move = parseMove(msg.move);
      if (!move) return fail('That move is malformed.');
      const next = applyMove(room.state, move);
      if (next === room.state) return fail('That move is not legal.');
      room.state = next;
      room.rematch = { W: false, B: false };
      broadcast(room);
      return;
    }

    if (msg.t === 'resign') {
      if (c.role === 'spectator' || room.resigned || room.state.winner) return;
      room.resigned = c.role;
      broadcast(room);
      return;
    }

    if (msg.t === 'rematch') {
      if (c.role === 'spectator') return;
      if (!room.resigned && !room.state.winner) return fail('The game is not over yet.');
      room.rematch[c.role] = true;
      if (room.rematch.W && room.rematch.B) {
        // new game with colours swapped, same setup
        room.seats = { W: room.seats.B, B: room.seats.W };
        for (const k of conns.values()) if (k.room === room && (k.role === 'W' || k.role === 'B')) k.role = other(k.role);
        room.state = room.start ? buildGame(room.start.position!, room.start.first) : createGame();
        room.resigned = null;
        room.rematch = { W: false, B: false };
        for (const k of conns.values()) if (k.room === room && k.role !== null) send(k.ws, { t: 'joined', code: room.code, token: k.role === 'spectator' ? null : room.seats[k.role], role: k.role });
      }
      broadcast(room);
    }
  }

  function parse(raw: string): ClientMsg | null {
    try {
      const m = JSON.parse(raw) as Record<string, unknown>;
      if (!m || typeof m.t !== 'string') return null;
      return m as unknown as ClientMsg;
    } catch { return null; }
  }

  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
      const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
      let file = join(staticDir, rel);
      if (file !== staticDir && !file.startsWith(staticDir + sep)) { res.writeHead(403).end(); return; }
      let st = await stat(file).catch(() => null);
      if (st?.isDirectory()) { file = join(file, 'index.html'); st = await stat(file).catch(() => null); }
      if (!st && !extname(rel)) { file = join(staticDir, 'index.html'); st = await stat(file).catch(() => null); }
      if (!st) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(500).end();
    }
  });

  const wss = new WebSocketServer({
    server: http, path: '/ws', maxPayload: 64 * 1024,
    verifyClient: (info: { origin?: string }) => origins.length === 0 || (!!info.origin && origins.includes(info.origin)),
  });
  wss.on('connection', (ws) => {
    const c: Conn = { ws, room: null, role: null, alive: true, budget: 30, stamp: Date.now() };
    conns.set(ws, c);
    ws.on('pong', () => { c.alive = true; });
    ws.on('message', (data) => {
      const now = Date.now();
      c.budget = Math.min(30, c.budget + (now - c.stamp) / 330); // about 3 messages a second sustained
      c.stamp = now;
      if (c.budget < 1) { send(ws, { t: 'error', message: 'Slow down.' }); return; }
      c.budget -= 1;
      const msg = parse(data.toString());
      if (!msg) { send(ws, { t: 'error', message: 'Unreadable message.' }); return; }
      try { handle(c, msg); } catch { send(ws, { t: 'error', message: 'Something went wrong.' }); }
    });
    ws.on('close', () => {
      conns.delete(ws);
      if (c.room) broadcast(c.room);
    });
    ws.on('error', () => ws.terminate());
  });

  const sweep = setInterval(() => {
    for (const [ws, c] of conns) {
      if (!c.alive) { ws.terminate(); continue; }
      c.alive = false;
      ws.ping();
    }
    const now = Date.now();
    for (const [code, room] of rooms)
      if (now - room.touched > idleMs && ![...conns.values()].some((k) => k.room === room)) rooms.delete(code);
  }, 30000);
  sweep.unref();

  return new Promise((resolveP) => {
    http.listen(opts.port ?? 8080, () => {
      const addr = http.address();
      const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? 8080);
      resolveP({
        server: http, port, rooms,
        close: () => new Promise<void>((done) => {
          clearInterval(sweep);
          for (const ws of conns.keys()) ws.terminate();
          wss.close(() => http.close(() => done()));
        }),
      });
    });
  });
}

// run directly: node server-dist/index.mjs
const isMain = typeof process !== 'undefined' && process.argv[1] && /index\.m?js$/.test(process.argv[1]) && !process.env.VITEST;
if (isMain) {
  const port = Number(process.env.PORT ?? 8080);
  startServer({ port, staticDir: process.env.STATIC_DIR ?? 'dist', allowedOrigins: process.env.ALLOWED_ORIGINS })
    .then((s) => console.log(`The Board server listening on port ${s.port}`));
}
