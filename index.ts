import type { GameState, Move, Piece } from '../types';
import { bearMoves } from './bear';
import { cheetahMoves } from './cheetah';
import { deerMoves } from './deer';
import { dogMoves } from './dog';
import { elephantMoves } from './elephant';
import { horseMoves } from './horse';
import { kingMoves } from './king';
import { lionMoves } from './lion';
import { pawnMoves } from './pawn';
import { rabbitMoves } from './rabbit';

/** Every piece has its own legal-move generator; there is no universal movement system. */
export function legalMoves(s: GameState, p: Piece): Move[] {
  switch (p.type) {
    case 'King': return kingMoves(s, p);
    case 'Pawn': return pawnMoves(s, p);
    case 'Dog': return dogMoves(s, p);
    case 'Rabbit': return rabbitMoves(s, p);
    case 'Deer': return deerMoves(s, p);
    case 'Horse': return horseMoves(s, p);
    case 'Bear': return bearMoves(s, p);
    case 'Lion': return lionMoves(s, p);
    case 'Cheetah': return cheetahMoves(s, p);
    case 'Elephant': return elephantMoves(s, p);
  }
}
