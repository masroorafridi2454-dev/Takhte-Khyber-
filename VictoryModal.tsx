import type { GameState } from '../engine/types';

interface Props { state: GameState; onNew: () => void; onClose: () => void; onMenu: () => void }

export default function VictoryModal({ state, onNew, onClose, onMenu }: Props) {
  if (!state.winner) return null;
  const win = state.winner === 'W' ? 'White' : 'Brown';
  const lose = state.winner === 'W' ? 'Brown' : 'White';
  return (
    <div className="win">
      <div>
        <h2>{win.toUpperCase()} WINS!</h2>
        <p>{state.winReason === 'capture' ? `The ${lose} King has been captured.` : `The ${win} King has reached the Throne.`}</p>
        <button className="nb" onClick={onNew}>New game</button>
        <button className="nb" onClick={onClose}>View board</button>
        <button className="nb" onClick={onMenu}>Menu</button>
      </div>
    </div>
  );
}
