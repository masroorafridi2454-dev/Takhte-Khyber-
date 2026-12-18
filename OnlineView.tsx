import { useEffect, useMemo, useRef, useState } from 'react';
import Board from './Board';
import PlayerBar from './GameHeader';
import MoveHistory from './MoveHistory';
import { defaultWsUrl, useOnlineGame } from '../hooks/useOnlineGame';
import { legalMoves } from '../engine/movement';
import { pieceAt } from '../engine/board';
import { isCode } from '../online/protocol';
import { loadStart } from '../engine/positionStorage';
import type { Side } from '../engine/types';

interface Props {
  hints: boolean;
  onMenu: () => void;
  /** for tests or custom hosting; defaults to this page's own host */
  url?: string;
  store?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  initialCode?: string;
}

const SN: Record<Side, string> = { W: 'White', B: 'Brown' };

/** Play against a friend over the internet. The server checks every move with the real rules. */
export default function OnlineView({ hints, onMenu, url, store, initialCode }: Props) {
  const { view, create, join, move, resign, rematch } = useOnlineGame(url ?? defaultWsUrl(), store);
  const [color, setColor] = useState<Side | 'random'>('random');
  const [kind, setKind] = useState<'classic' | 'freestyle'>('classic');
  const [code, setCode] = useState(initialCode ?? '');
  const [selected, setSelected] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);
  const freestyle = useMemo(() => loadStart(), []);

  useEffect(() => {
    if (!started.current && initialCode && isCode(initialCode.toUpperCase())) { started.current = true; join(initialCode); }
  }, [initialCode, join]);

  const { state, role } = view;
  const mySide: Side | null = role === 'W' || role === 'B' ? role : null;
  const myTurn = !!state && !!mySide && state.turn === mySide && !state.winner && !view.resigned && view.full;
  const moves = useMemo(() => {
    const p = state?.pieces.find((x) => x.id === selected);
    return state && p && myTurn && p.side === mySide ? legalMoves(state, p) : [];
  }, [state, selected, myTurn, mySide]);

  const tap = (r: number, c: number) => {
    if (!state) return;
    const m = moves.find((x) => x.row === r && x.col === c);
    if (m) { move(m); setSelected(null); return; }
    const p = pieceAt(state.pieces, r, c);
    setSelected(p && myTurn && p.side === mySide ? p.id : null);
  };

  const invite = view.code ? `${location.origin}${location.pathname}#join=${view.code}` : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(invite); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
  };

  if (!state || !view.code) {
    return (
      <main>
        <h1>Play online</h1>
        <p className="sub">Play a friend over the internet. No accounts needed: just share the link or the room code.</p>
        {view.link === 'failed' && <p className="errs">{view.error || 'Could not reach the game server.'} Online play needs this page to be hosted together with its game server (see the README).</p>}
        {view.error && view.link !== 'failed' && <p className="errs">{view.error}</p>}
        <h2 className="hh">Start a game</h2>
        <div className="row">
          <label>I play <select value={color} onChange={(e) => setColor(e.target.value as Side | 'random')}>
            <option value="random">Random</option><option value="W">White</option><option value="B">Brown</option>
          </select></label>
          <label>Setup <select value={kind} onChange={(e) => setKind(e.target.value as 'classic' | 'freestyle')}>
            <option value="classic">Classic</option>
            <option value="freestyle" disabled={!freestyle}>{freestyle ? 'My Freestyle setup' : 'Freestyle (build one first)'}</option>
          </select></label>
        </div>
        <button className="mb pri" disabled={view.link === 'connecting'} onClick={() => create(color, kind === 'freestyle' && freestyle ? { position: freestyle.pieces, first: freestyle.first } : undefined)}>
          {view.link === 'connecting' ? 'Connecting…' : 'Create game'}
        </button>
        <h2 className="hh">Join a game</h2>
        <div className="row">
          <input className="txt" placeholder="Room code" value={code} maxLength={5} autoCapitalize="characters" onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <button className="nb" disabled={!isCode(code)} onClick={() => join(code)}>Join</button>
        </div>
        <button className="nb" onClick={onMenu}>Menu</button>
      </main>
    );
  }

  const opp: Side | null = mySide ? (mySide === 'W' ? 'B' : 'W') : null;
  const waiting = !view.full;
  const status = view.link === 'reconnecting' ? 'Connection lost. Reconnecting…'
    : waiting ? 'Waiting for your opponent to join…'
    : view.resigned ? `${SN[view.resigned]} resigned.`
    : state.winner ? `${SN[state.winner]} wins${state.winReason === 'throne' ? ': the King reached the Throne.' : ': the King was captured.'}`
    : mySide ? (myTurn ? 'Your turn. Tap a piece, then a marked square.' : `Waiting for ${SN[state.turn]} to move…`)
    : `Watching. ${SN[state.turn]} to move.`;
  const over = !!state.winner || !!view.resigned;
  const oppConnected = opp ? view.connected[opp] : true;
  const top: Side = mySide === 'B' ? 'W' : 'B';
  const bottom: Side = mySide === 'B' ? 'B' : 'W';

  return (
    <main>
      <h1>Online game</h1>
      <p className="sub">Room <b>{view.code}</b> · you are {mySide ? SN[mySide] : 'a spectator'}{view.spectators ? ` · ${view.spectators} watching` : ''}</p>
      {waiting && (
        <div className="exp-note on">
          Send this link to your friend: <b>{invite}</b>
          <div className="row"><button className="nb" onClick={copy}>{copied ? 'Copied' : 'Copy invite link'}</button></div>
        </div>
      )}
      <PlayerBar state={state} side={top} you={mySide === top} />
      <Board state={state} selected={selected} moves={moves} last={view.last} hints={hints} flip={mySide === 'B'} onTap={tap} />
      <PlayerBar state={state} side={bottom} you={mySide === bottom} />
      <p className="info">{status}{!waiting && opp && !oppConnected && !over ? ` ${SN[opp]} is disconnected and can rejoin.` : ''}{view.error ? ` ${view.error}` : ''}</p>
      <div className="row">
        {mySide && !over && !waiting && <button className="nb" onClick={resign}>Resign</button>}
        {mySide && over && (
          <button className="nb" disabled={view.rematch[mySide]} onClick={rematch}>
            {view.rematch[mySide] ? 'Waiting for opponent…' : opp && view.rematch[opp] ? 'Accept rematch' : 'Rematch (swap colours)'}
          </button>
        )}
        <button className="nb" onClick={onMenu}>Leave</button>
      </div>
      <MoveHistory history={state.history} />
    </main>
  );
}
