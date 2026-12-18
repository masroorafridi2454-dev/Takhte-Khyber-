# The Board

A two-player strategy board game on an 11x11 grid (White vs Brown). Built with React, TypeScript and Vite.
The game engine (`src/engine`) is independent of the UI (`src/components`, `src/hooks`).

## Run

    npm install
    npm run dev        # play locally
    npm test           # engine unit tests + render check
    npm run build      # typecheck and production build in dist/
    npm run build:single   # one self-contained HTML file in dist-single/

## Layout

- `src/engine/` rules only: coordinates, setup, one move generator per piece (`movement/`), protection,
  King charges, special moves, victory, game state and save validation.
- `src/engine/config.ts` rules the rulebook marks as needing confirmation (Horse teleport squares,
  how ring routes block).
- `src/components/`, `src/hooks/useGame.ts`, `src/styles/` the interface.
- `src/engine/__tests__/` unit tests for every piece, the King, special moves, turns and saving.

## Rules decisions made with the game's creator

- Each King starts with 1 charge and only begins charging after its first move; it moves forward only.
- Only the Cheetah, the Bear and Pawns landing on Pawns jump. The Horse and Lion do not.
- Horse and Lion ring squares off the straight line need one of the two L-shaped routes to be empty.
- Dog and Lion spray kill the whole diagonal Pawn line and land on the last Pawn's square.
- The Elephant moves one square in any direction, cannot capture, and only a Lion can kill it.

## Not defined in the rulebook (so not implemented)

Draws, stalemate, repetition and turn limits. The danger check ignores the enemy King as an attacker.

## Modes

- **Classic**: the original start. Its engine output is locked by a golden snapshot test
  (`classic-regression.test.ts`), so any change to Classic fails the tests.
- **Freestyle**: build any starting position (`engine/position.ts`). Pieces may go on any square, any number of
  pieces up to the army limits, exactly one King per side on the King Road (not on the Throne), then choose who
  moves first. Start builds a normal game with `buildGame`, so every rule is identical to Classic.
  Arrangements are saved by name (`engine/positionStorage.ts`) and always validated when loaded.
- **Sandbox**: `engine/sandbox.ts`. Real legal moves go through `applyMove` and are recorded. Repositioning, adding
  and removing pieces are separate experimental edits that never create moves. Undo/redo, King charges and an
  optional alternate-turns switch.

Storage keys are separate per mode, so no mode can overwrite another's saves.

## Analysis (Stage 1)

`src/engine/analysis/` reads the position and never changes it. It uses the real `legalMoves` and the engine's
own `resolveMove`, so it has no movement rules of its own, and the engine never imports it (tests enforce both).

- `blockedSquares`: squares a piece could reach on an empty board but cannot now, with the reason.
- `analyzePosition`: real capturing threats for each side, Elephant protection, opportunities for the side to
  move (captures, spray, Smash, teleport, Lion creation, reaching the Throne) and King routes to F6.

- `previewMove` (Stage 2): the position after a legal move, built by the real `applyMove` on a copy, with a
  comparison of threats, King exposure, protection, attacking chances and road blocks. Nothing is committed
  until you choose "Play this move".

- `tree.ts` / `summary.ts` (Stage 3): an analysis tree of full positions, each produced by the real `applyMove`
  from its parent, so turns alternate exactly like a real match. Navigation (back, next, original position,
  alternatives), pinning up to 3 lines and a plain-count comparison. It works on a copy of the match.

- `search.ts` / `evaluate.ts` / `weights.ts` (Stage 4): alpha-beta negamax over the real rules, with move ordering,
  killer moves, a Zobrist-hashed transposition table, iterative deepening, a one-step capture search at the leaves,
  and multi-line reporting. It is a generator that `runSearch` drives in short slices, so the page stays responsive
  and the search can be stopped. A test proves it returns exactly the same value as plain minimax on small
  positions. `applyValidatedMove` (in `gameState.ts`) is the same move application as `applyMove`, without a second
  validation; a test proves they agree.
- The evaluation scores nine factors (material by piece role, King route, King safety, mobility and Lion activity,
  attacking chances, Elephant protection, Pawn formations, charges, centre control) and explains each one.
  The weights in `weights.ts` are starting estimates to tune later. It is an estimate, never a certainty.

Measured speed (on the build server): depth 3 in under a second from the start position and depth 4 in about two
seconds. Expect a phone to be several times slower. Depth 5 can take much longer and is capped at 30 seconds.

- `discover.ts` (Stage 5): combination discovery from search results, with no list of known strategies. A line is
  reported when it is worth clearly more at full depth than after only its first move (a hidden payoff), or forces
  a win. Tags such as "Three Pawns become a Lion", "Diagonal spray", "King Smash", "Elephant protection supports the
  attack" or "Bear blocks the enemy King's road" only describe what happens in the line. Every line is replayed by
  the real engine. Results are limited by the search depth and are not a complete list.

Planned stage: a computer opponent that reuses the same search.

## Online play (anyone with a link, no accounts)

One small Node service serves the web app and runs the game server. Players open the same address, one presses
**Play online → Create game**, and sends the invite link (`https://your-host/#join=ABCDE`) or the 5-letter room code.

How it works
- The server (`server/index.ts`) is the referee. It keeps each match and checks every move with the same rules
  engine the browser uses (`applyMove`), so an illegal or out-of-turn move is refused and cannot be forced through
  by a modified browser. Both players are sent the resulting position.
- A seat is a random secret token kept in the player's browser, so a dropped player (closed tab, phone sleep)
  reconnects to the same seat. A third person opening the link watches as a spectator and cannot move.
- Games can start from Classic or from a saved Freestyle setup (the server validates the setup). Resign and a
  colour-swapping rematch are included. Message size and rate are limited; idle rooms are removed after 6 hours.
- Rooms live in memory: restarting the server ends running games. There is no clock, chat or ranking.

Run it on your computer

    npm install
    npm run build:all      # web app in dist/, server in server-dist/
    npm start              # open http://localhost:8080 in two browser windows

For development with live reload, run `npm start` in one terminal and `npm run dev` in another (Vite forwards
`/ws` to the server on port 8080).

Put it on the internet (any host that runs a Docker container or Node and supports WebSockets)
- **Render.com** (free tier): push this folder to a GitHub repository, then New → Blueprint and pick the repository.
  `render.yaml` and the `Dockerfile` do the rest. The free tier sleeps when idle, so the first visit takes about
  a minute to wake up.
- **Fly.io / Railway / Google Cloud Run**: deploy the `Dockerfile`. The container listens on `PORT` (default 8080).
- Optional: set `ALLOWED_ORIGINS=https://your-host` to refuse connections from other websites.

The single-file page published in the chat has no server, so its menu has no "Play online" button
(`npm run build:single` sets `VITE_ONLINE=false`).
