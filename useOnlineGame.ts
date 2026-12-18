import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameState, Move, Side } from '../engine/types';
import type { Position } from '../engine/position';
import type { ClientMsg, Role, ServerMsg } from '../online/protocol';
import { name, parse } from '../engine/coordinates';
import type { LastMove } from './useGame';

export type Link = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'failed';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface OnlineView {
  link: Link;
  code: string | null;
  role: Role | null;
  state: GameState | null;
  connected: Record<Side, boolean>;
  resigned: Side | null;
  rematch: Record<Side, boolean>;
  spectators: number;
  full: boolean;
  error: string;
  last: LastMove | null;
}

export const defaultWsUrl = (): string => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const tokenKey = (code: string) => `theboard-online-${code}`;

/** What changed between two positions, for the slide and capture animations. */
function lastBetween(prev: GameState | null, next: GameState): LastMove | null {
  if (!prev || next.history.length !== prev.history.length + 1) return null;
  const e = next.history[next.history.length - 1];
  const [fr, fc] = parse(e.from);
  const [tr, tc] = parse(e.to);
  const mover = prev.pieces.find((p) => p.row === fr && p.col === fc);
  if (!mover) return null;
  const gone = prev.pieces.filter((x) => x.side !== mover.side && !next.pieces.some((y) => y.id === x.id)).map((x) => name(x.row, x.col));
  const kind = e.special === 'Horse teleport' ? 'teleport' : e.special?.includes('Pawn') ? 'stack' : e.special === 'Diagonal spray' ? 'spray' : e.special === 'King Smash' ? 'smash' : 'move';
  return { pieceId: mover.id, from: [fr, fc], to: [tr, tc], kind, gone, seq: next.history.length };
}

/**
 * Connection to the game server. The server is the referee: this hook only sends requests and shows
 * what the server reports. It reconnects automatically and re-takes its seat with a saved token.
 */
export function useOnlineGame(url: string, store: Store | null = typeof localStorage === 'undefined' ? null : localStorage) {
  const [v, setV] = useState<OnlineView>({
    link: 'idle', code: null, role: null, state: null, connected: { W: false, B: false },
    resigned: null, rematch: { W: false, B: false }, spectators: 0, full: false, error: '', last: null,
  });
  const ws = useRef<WebSocket | null>(null);
  const alive = useRef(true);
  const want = useRef<{ code: string } | null>(null); // the room to return to after a dropped connection
  const retry = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prev = useRef<GameState | null>(null);

  const patch = (p: Partial<OnlineView>) => { if (alive.current) setV((o) => ({ ...o, ...p })); };

  const open = useCallback((first: ClientMsg | null) => {
    if (ws.current && ws.current.readyState <= 1) { if (first) ws.current.send(JSON.stringify(first)); return; }
    patch({ link: retry.current ? 'reconnecting' : 'connecting', error: '' });
    let sock: WebSocket;
    try { sock = new WebSocket(url); } catch { patch({ link: 'failed', error: 'Could not reach the game server.' }); return; }
    ws.current = sock;
    let opened = false;
    sock.onopen = () => {
      opened = true;
      retry.current = 0;
      patch({ link: 'open' });
      if (first) sock.send(JSON.stringify(first));
      else if (want.current) {
        const t = store?.getItem(tokenKey(want.current.code)) ?? undefined;
        sock.send(JSON.stringify({ t: 'join', code: want.current.code, token: t }));
      }
    };
    sock.onmessage = (e) => {
      let m: ServerMsg;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.t === 'joined') {
        want.current = { code: m.code };
        if (m.token) { try { store?.setItem(tokenKey(m.code), m.token); } catch { /* ignore */ } }
        prev.current = null;
        patch({ code: m.code, role: m.role, error: '', last: null });
      } else if (m.t === 'state') {
        const last = lastBetween(prev.current, m.state);
        prev.current = m.state;
        patch({ state: m.state, connected: m.connected, resigned: m.resigned, rematch: m.rematch, spectators: m.spectators, full: m.full, last, error: '' });
      } else if (m.t === 'error') {
        patch({ error: m.message });
      }
    };
    sock.onerror = () => { /* the close event that follows reports the problem */ };
    sock.onclose = () => {
      if (!alive.current) return;
      if (ws.current === sock) ws.current = null;
      if (want.current && opened) {
        // dropped mid-game: try again with growing pauses
        const wait = Math.min(15000, 1000 * 2 ** retry.current);
        retry.current += 1;
        patch({ link: 'reconnecting' });
        timer.current = setTimeout(() => open(null), wait);
      } else {
        patch({ link: 'failed', error: opened ? 'The connection closed.' : 'Could not reach the game server.' });
      }
    };
  }, [url, store]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      ws.current?.close();
    };
  }, []);

  const send = (m: ClientMsg) => {
    if (ws.current && ws.current.readyState === 1) ws.current.send(JSON.stringify(m));
  };

  return {
    view: v,
    create: (color: Side | 'random', setup?: { position: Position; first: Side }) =>
      open({ t: 'create', color, ...(setup ? { position: setup.position, first: setup.first } : {}) }),
    join: (code: string) => {
      const c = code.trim().toUpperCase();
      want.current = { code: c };
      open({ t: 'join', code: c, token: store?.getItem(tokenKey(c)) ?? undefined });
    },
    move: (move: Move) => send({ t: 'move', move }),
    resign: () => send({ t: 'resign' }),
    rematch: () => send({ t: 'rematch' }),
  };
}
