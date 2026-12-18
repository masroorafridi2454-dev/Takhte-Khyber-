import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './index';
import type { ClientMsg, ServerMsg } from '../src/online/protocol';
import { applyMove, createGame } from '../src/engine/gameState';
import { classicPosition } from '../src/engine/position';
import { find } from '../src/engine/__tests__/helpers';
import type { Move } from '../src/engine/types';

let srv: Awaited<ReturnType<typeof startServer>>;
const dir = mkdtempSync(join(tmpdir(), 'board-'));
mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'index.html'), '<html>The Board</html>');
writeFileSync(join(dir, 'assets', 'a.js'), 'console.log(1)');
writeFileSync(join(dir, '..', 'secret.txt'), 'nope');

beforeAll(async () => { srv = await startServer({ port: 0, staticDir: dir }); });
afterAll(async () => { await srv.close(); });

class Client {
  ws: WebSocket;
  inbox: ServerMsg[] = [];
  waiting: ((m: ServerMsg) => boolean)[] = [];
  opened: Promise<void>;
  constructor() {
    this.ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    this.opened = new Promise((r) => this.ws.on('open', () => r()));
    this.ws.on('message', (d) => { this.inbox.push(JSON.parse(d.toString())); this.flush(); });
  }
  private flush() { /* wake waiters */ this.waiting.forEach((w) => w({ t: 'error', message: '' })); }
  async send(m: ClientMsg | string) { await this.opened; this.ws.send(typeof m === 'string' ? m : JSON.stringify(m)); }
  async next<T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true): Promise<Extract<ServerMsg, { t: T }>> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const i = this.inbox.findIndex((m) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>));
      if (i >= 0) return this.inbox.splice(i, 1)[0] as Extract<ServerMsg, { t: T }>;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${t}; inbox=${JSON.stringify(this.inbox.map((m) => m.t))}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  close() { this.ws.close(); }
}

async function twoPlayers(extra: Partial<Extract<ClientMsg, { t: 'create' }>> = {}) {
  const a = new Client();
  const b = new Client();
  await a.send({ t: 'create', color: 'W', ...extra });
  const ja = await a.next('joined');
  await b.send({ t: 'join', code: ja.code });
  const jb = await b.next('joined');
  await a.next('state', (s) => s.full);
  await b.next('state', (s) => s.full);
  return { a, b, ja, jb };
}
const stateOf = async (c: Client) => (await c.next('state')).state;

describe('online game server', () => {
  it('creates a room, seats the second player and shares the starting position', async () => {
    const { a, b, ja, jb } = await twoPlayers();
    expect(ja.role).toBe('W');
    expect(jb.role).toBe('B');
    expect(ja.code).toMatch(/^[A-HJ-NP-Z2-9]{5}$/);
    expect(jb.token).not.toBe(ja.token);
    a.close(); b.close();
  });
  it('plays real moves, alternating turns, with the same engine as the browser', async () => {
    const { a, b } = await twoPlayers();
    let real = createGame();
    const play = async (who: Client, other: Client, from: string, to: string) => {
      const m = find(real, from, to)!;
      real = applyMove(real, m);
      await who.send({ t: 'move', move: m });
      const sa = await who.next('state', (s) => s.state.history.length === real.history.length);
      const sb = await other.next('state', (s) => s.state.history.length === real.history.length);
      expect(sa.state).toEqual(real);
      expect(sb.state).toEqual(real);
    };
    await play(a, b, 'B6', 'C6');
    await play(b, a, 'J6', 'I6');
    await play(a, b, 'A5', 'C4');
    a.close(); b.close();
  });
  it('rejects illegal moves, moves out of turn and malformed moves, and the game goes on', async () => {
    const { a, b } = await twoPlayers();
    const bad: Move = { pieceId: 1, row: 5, col: 5, kind: 'move' };
    await a.send({ t: 'move', move: bad });
    expect((await a.next('error')).message).toContain('not legal');
    const real = createGame();
    await b.send({ t: 'move', move: find(real, 'J6', 'I6')! });
    expect((await b.next('error')).message).toContain('not your turn');
    await a.send({ t: 'move', move: { pieceId: 'x', row: 1, col: 1, kind: 'move' } as unknown as Move });
    expect((await a.next('error')).message).toContain('malformed');
    await a.send({ t: 'move', move: find(real, 'B6', 'C6')! });
    expect((await b.next('state', (s) => s.state.history.length === 1)).state.turn).toBe('B');
    a.close(); b.close();
  });
  it('lets a player reconnect with their token and keeps spectators read-only', async () => {
    const { a, b, ja } = await twoPlayers();
    a.close();
    await b.next('state', (s) => !s.connected.W);
    const a2 = new Client();
    await a2.send({ t: 'join', code: ja.code, token: ja.token! });
    expect((await a2.next('joined')).role).toBe('W');
    await b.next('state', (s) => s.connected.W);
    const spec = new Client();
    await spec.send({ t: 'join', code: ja.code });
    const js = await spec.next('joined');
    expect(js.role).toBe('spectator');
    expect(js.token).toBeNull();
    await spec.send({ t: 'move', move: find(createGame(), 'B6', 'C6')! });
    expect((await spec.next('error')).message).toContain('Spectators');
    a2.close(); b.close(); spec.close();
  });
  it('waits for an opponent, rejects bad codes and a second create', async () => {
    const a = new Client();
    await a.send({ t: 'create', color: 'W' });
    await a.next('joined');
    await a.send({ t: 'move', move: find(createGame(), 'B6', 'C6')! });
    expect((await a.next('error')).message).toContain('opponent');
    await a.send({ t: 'create', color: 'W' });
    expect((await a.next('error')).message).toContain('already');
    const x = new Client();
    await x.send({ t: 'join', code: 'ZZZZZ' });
    expect((await x.next('error')).message).toContain('No game');
    await x.send({ t: 'join', code: 'bad' });
    expect((await x.next('error')).message).toContain('not valid');
    a.close(); x.close();
  });
  it('ends the game on a King capture, refuses further moves, then offers a rematch with colours swapped', async () => {
    const pos = [
      { type: 'King', side: 'W', row: 0, col: 0 }, { type: 'King', side: 'B', row: 10, col: 10 },
      { type: 'Rabbit', side: 'W', row: 10, col: 2 },
    ] as const;
    const { a, b } = await twoPlayers({ position: [...pos] as never, first: 'W' });
    const s0 = await stateOf(a).catch(() => null);
    void s0;
    const m: Move = { pieceId: 3, row: 10, col: 10, kind: 'capture' };
    await a.send({ t: 'move', move: m });
    const end = await b.next('state', (s) => !!s.state.winner);
    expect(end.state.winner).toBe('W');
    await b.send({ t: 'move', move: { pieceId: 2, row: 9, col: 10, kind: 'move' } });
    expect((await b.next('error')).message).toContain('over');
    await a.send({ t: 'rematch' });
    await b.send({ t: 'rematch' });
    const ra = await a.next('joined');
    const rb = await b.next('joined');
    expect(ra.role).toBe('B');
    expect(rb.role).toBe('W');
    const fresh = await b.next('state', (s) => !s.state.winner && s.state.history.length === 0);
    expect(fresh.state.pieces).toHaveLength(3); // same custom setup
    a.close(); b.close();
  });
  it('supports resigning', async () => {
    const { a, b } = await twoPlayers();
    await b.send({ t: 'resign' });
    const s = await a.next('state', (x) => x.resigned === 'B');
    expect(s.resigned).toBe('B');
    await a.send({ t: 'move', move: find(createGame(), 'B6', 'C6')! });
    expect((await a.next('error')).message).toContain('over');
    a.close(); b.close();
  });
  it('validates custom setups and survives garbage', async () => {
    const c = new Client();
    await c.send({ t: 'create', color: 'W', position: [{ type: 'Pawn', side: 'W', row: 1, col: 1 }] });
    expect((await c.next('error')).message).toContain('not valid');
    await c.send('{not json');
    expect((await c.next('error')).message).toContain('Unreadable');
    await c.send(JSON.stringify({ t: 'nonsense' }));
    expect((await c.next('error')).message).toContain('Join a game first');
    await c.send(JSON.stringify({ t: 'create', color: 'W', position: classicPosition().filter((p) => p.side === 'W') }));
    expect((await c.next('error')).message).toContain('not valid'); // no Kings
    c.close();
    const big = new Client();
    await big.opened;
    big.ws.send('x'.repeat(100000));
    await new Promise((r) => big.ws.on('close', r)); // oversized frames are refused
  });
  it('serves the web app and blocks path tricks', async () => {
    const base = `http://127.0.0.1:${srv.port}`;
    expect(await (await fetch(`${base}/`)).text()).toContain('The Board');
    expect(await (await fetch(`${base}/assets/a.js`)).text()).toContain('console.log');
    expect(await (await fetch(`${base}/join/anything`)).text()).toContain('The Board'); // single page app
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    expect((await fetch(`${base}/nothing.png`)).status).toBe(404);
    for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const r = await fetch(`${base}${p}`);
      expect(await r.text()).not.toContain('nope');
    }
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405);
  });
});
