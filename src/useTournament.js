import { useCallback, useEffect, useRef, useState } from 'react';
import { accountRequest } from './playerApi.js';
import { tournamentPoints } from './leaderboardWeights.js';
import { defaultTournamentSeconds } from './arenaModes.js';

export function useTournament({ token, queue }, fighterId, shared) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(0);
  const offset = useRef(0);
  const action = useRef(false);
  const serial = useRef(0);
  const polling = useRef(false);
  const nextCheck = useRef(0);
  const match = data?.match;
  const playing = Boolean(match && !match.finished);

  const run = useCallback(async (operation, fields = {}) => {
    const check = operation === 'status';
    if (!token || action.current || (check && polling.current)) return false;
    const requestId = ++serial.current;
    if (check) polling.current = true;
    else {
      action.current = true;
      setBusy(true);
      setError('');
    }
    try {
      if (operation === 'enter') {
        await queue.flush();
        if (queue.dirty) throw new Error('Sync your selected fighter before entering the lobby.');
        fields = { fighterId };
      }
      const sent = performance.now();
      const response = await accountRequest('tournament', { ...fields, operation }, token);
      if (serial.current !== requestId) return false;
      const received = performance.now();
      // Use the server clock even on devices with an inaccurate wall clock.
      offset.current = response.now - (sent + received) / 2;
      setNow(received + offset.current);
      setData(response);
      setError('');
      const game = response.match;
      const delay = game?.paused ? 1000
        : game && !game.finished ? Math.min(1000, Math.max(100, game.deadline - response.now))
        : response.lobby.some(row => row.seat === response.seat && row.status === 'open') ? 1100 : 3000;
      nextCheck.current = received + delay;
      return true;
    } catch (problem) {
      if (serial.current === requestId) {
        setError(problem.message);
        if (problem.status === 401) setData(null);
        nextCheck.current = performance.now() + (problem.status === 429 ? 10000 : 1500);
      }
      return false;
    } finally {
      if (check) polling.current = false;
      else {
        action.current = false;
        setBusy(false);
      }
    }
  }, [token, queue, fighterId]);

  const refresh = useCallback(() => run('status'), [run]);
  useEffect(() => {
    if (!token) return;
    function tick() {
      if (!document.hidden && performance.now() >= nextCheck.current) refresh();
    }
    function wake() {
      if (!document.hidden) refresh();
    }
    wake();
    const timer = setInterval(tick, 200);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      ++serial.current;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [refresh, token]);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setNow(performance.now() + offset.current), 150);
    return () => clearInterval(timer);
  }, [playing]);

  // If our own connection stalls, show the same reconnect window locally.
  // Only the server decides whether an absence has actually expired.
  const away = playing && now - data.now > 6000;
  return {
    data: data && { ...data,
      match: away ? { ...match, paused: true, away: true, disconnectAt: data.now + 120000 } : match,
      lobby: data.lobby.map(row => row.seat === data.seat
        ? { ...row, selected: row.fighterId === fighterId } : row) },
    now, busy, error, refresh, seconds: shared.tournamentSeconds ?? defaultTournamentSeconds,
    // Bind actions to the round the player actually saw, even if a poll
    // reaches the browser at the exact moment they press Submit.
    run(operation, fields) {
      if (operation === 'submit') return run(operation, { ...fields, matchId: match.id, round: match.round });
      if (match && (operation === 'leave' || operation === 'dismiss')) return run(operation, { matchId: match.id });
      return run(operation, fields);
    },
    points: tournamentPoints(shared.leaderboardWeights),
  };
}
