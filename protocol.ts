import type { GameState, Move, MoveKind, Side } from '../engine/types';
import type { Position } from '../engine/position';

/** Messages between a browser and the game server (JSON over a WebSocket). */
export type ClientMsg =
  | { t: 'create'; color: Side | 'random'; position?: Position; first?: Side }
  | { t: 'join'; code: string; token?: string }
  | { t: 'move'; move: Move }
  | { t: 'resign' }
  | { t: 'rematch' };

export type Role = Side | 'spectator';

export type ServerMsg =
  | { t: 'joined'; code: string; token: string | null; role: Role }
  | {
      t: 'state';
      state: GameState;
      connected: Record<Side, boolean>;
      resigned: Side | null;
      rematch: Record<Side, boolean>;
      spectators: number;
      /** true once both seats have been taken at least once */
      full: boolean;
    }
  | { t: 'error'; message: string };

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
export const CODE_LENGTH = 5;
export const isCode = (s: unknown): s is string =>
  typeof s === 'string' && s.length === CODE_LENGTH && [...s].every((c) => CODE_ALPHABET.includes(c));

const KINDS: MoveKind[] = ['move', 'capture', 'smash', 'teleport', 'stack', 'spray'];

/** Strict shape check for a move received from the network (legality is checked by the engine). */
export function parseMove(x: unknown): Move | null {
  if (!x || typeof x !== 'object') return null;
  const m = x as Record<string, unknown>;
  if (!Number.isInteger(m.pieceId) || !Number.isInteger(m.row) || !Number.isInteger(m.col)) return null;
  if (!KINDS.includes(m.kind as MoveKind)) return null;
  if (m.dir !== undefined && m.dir !== -1 && m.dir !== 1) return null;
  const out: Move = { pieceId: m.pieceId as number, row: m.row as number, col: m.col as number, kind: m.kind as MoveKind };
  if (m.dir !== undefined) out.dir = m.dir as number;
  return out;
}
