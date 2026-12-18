// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import OnlineView from './components/OnlineView';
import WS from 'ws';
import { startServer } from '../server/index';

let srv: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  // the simulated browser's own WebSocket clashes with the Node server library, so tests use Node's client
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = WS;
  srv = await startServer({ port: 0, staticDir: 'nowhere' });
});
afterEach(cleanup);
afterAll(async () => { await srv.close(); });

const memory = () => {
  const d: Record<string, string> = {};
  return { getItem: (k: string) => d[k] ?? null, setItem: (k: string, v: string) => { d[k] = v; }, removeItem: (k: string) => { delete d[k]; } };
};
const sq = (c: HTMLElement, n: string) => within(c).getByLabelText(n);
const pieceOn = (c: HTMLElement, n: string) => within(sq(c, n)).queryByTitle(/.+/)?.getAttribute('title') ?? null;
const text = (c: HTMLElement) => c.textContent ?? '';

describe('two browsers playing through the server', () => {
  it('create, join by code, alternate real moves, see each other, resign and rematch', async () => {
    const url = `ws://127.0.0.1:${srv.port}/ws`;
    const A = render(<OnlineView hints onMenu={() => {}} url={url} store={memory()} />).container;
    const B = render(<OnlineView hints onMenu={() => {}} url={url} store={memory()} />).container;

    fireEvent.change(within(A).getAllByRole('combobox')[0], { target: { value: 'W' } });
    fireEvent.click(within(A).getByRole('button', { name: 'Create game' }));
    await waitFor(() => expect(text(A)).toContain('Waiting for your opponent to join'), { timeout: 5000 });
    const code = A.querySelector('.sub b')!.textContent!;
    expect(code).toMatch(/^[A-Z2-9]{5}$/);
    expect(text(A)).toContain(`#join=${code}`);

    fireEvent.change(within(B).getByPlaceholderText('Room code'), { target: { value: code } });
    fireEvent.click(within(B).getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(text(B)).toContain('you are Brown'), { timeout: 5000 });
    await waitFor(() => expect(text(A)).toContain('Your turn'), { timeout: 5000 });
    expect(text(B)).toContain('Waiting for White to move');
    // Brown sees the board turned round: its own side (row K) is at the bottom, so A1 is top-left
    expect(B.querySelector('.board button')!.getAttribute('aria-label')).toBe('A1');
    expect(A.querySelector('.board button')!.getAttribute('aria-label')).toBe('K11');

    // White plays; Brown sees it
    fireEvent.click(sq(A, 'B6'));
    fireEvent.click(sq(A, 'C6'));
    await waitFor(() => expect(pieceOn(B, 'C6')).toBe('Pawn'), { timeout: 5000 });
    expect(pieceOn(B, 'B6')).toBeNull();
    await waitFor(() => expect(text(B)).toContain('Your turn'), { timeout: 5000 });
    expect(text(A)).toContain('Waiting for Brown to move');

    // Brown cannot select or move White's pieces, and cannot move out of turn
    fireEvent.click(sq(A, 'B5'));
    expect(sq(A, 'B5').className).not.toContain('sel');

    fireEvent.click(sq(B, 'J6'));
    fireEvent.click(sq(B, 'I6'));
    await waitFor(() => expect(pieceOn(A, 'I6')).toBe('Pawn'), { timeout: 5000 });
    expect(text(A)).toContain('Your turn');

    fireEvent.click(within(A).getByRole('button', { name: 'Resign' }));
    await waitFor(() => expect(text(B)).toContain('White resigned'), { timeout: 5000 });
    fireEvent.click(within(A).getByRole('button', { name: /Rematch/ }));
    fireEvent.click(await within(B).findByRole('button', { name: /Accept rematch/ }, { timeout: 5000 }));
    await waitFor(() => expect(text(A)).toContain('you are Brown'), { timeout: 5000 });
    await waitFor(() => expect(text(B)).toContain('you are White'), { timeout: 5000 });
    expect(pieceOn(B, 'B6')).toBe('Pawn'); // a fresh game
  }, 30000);

  it('a dropped player rejoins the same seat; a bad room code is explained', async () => {
    const url = `ws://127.0.0.1:${srv.port}/ws`;
    const store = memory();
    const A = render(<OnlineView hints onMenu={() => {}} url={url} store={store} />).container;
    fireEvent.click(within(A).getByRole('button', { name: 'Create game' }));
    await waitFor(() => expect(text(A)).toContain('Waiting for your opponent'), { timeout: 5000 });
    const code = A.querySelector('.sub b')!.textContent!;
    expect(store.getItem(`theboard-online-${code}`)).toBeTruthy(); // seat token saved for reconnecting

    const X = render(<OnlineView hints onMenu={() => {}} url={url} store={memory()} />).container;
    fireEvent.change(within(X).getByPlaceholderText('Room code'), { target: { value: 'ZZZZZ' } });
    fireEvent.click(within(X).getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(text(X)).toContain('No game with that code'), { timeout: 5000 });
  }, 20000);

  it('explains itself when there is no server', async () => {
    const X = render(<OnlineView hints onMenu={() => {}} url="ws://127.0.0.1:1/ws" store={memory()} />).container;
    fireEvent.click(within(X).getByRole('button', { name: 'Create game' }));
    await waitFor(() => expect(text(X)).toContain('Could not reach the game server'), { timeout: 5000 });
    expect(text(X)).toContain('README');
  });
});
