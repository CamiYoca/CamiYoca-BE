import { randomInt } from 'node:crypto';
import { distance, gpsTolerance, missionPin } from './arena.js';
import type { Game, Player } from './types.js';

export function deal(used: Set<string>): number[] {
  for (;;) {
    const deck = Array.from({ length: 10 }, (_, i) => i + 1);
    const missions = Array.from({ length: 5 }, () => deck.splice(randomInt(deck.length), 1)[0]!);
    const key = [...missions].sort().join(',');
    if (used.has(key)) continue;
    used.add(key);
    return missions;
  }
}

export function taskScore(g: Game) {
  const crew = g.players.filter(p => p.role === 'crew');
  const done = crew.reduce((sum, p) => sum + p.done, 0);
  // Keep earned progress and retire unfinished tasks of players who left the arena.
  const remaining = crew.reduce((sum, p) =>
    sum + (p.status === 'active' || p.status === 'ghost' ? p.missions.length - p.done : 0), 0);
  return { done, total: done + remaining };
}

export function currentPin(g: Game, p: Player) {
  const id = p.missions[p.done];
  return id === undefined ? null : missionPin(g.settings, id);
}

export function completeMission(g: Game, p: Player, missionId: number) {
  const pin = currentPin(g, p);
  const reach = p.position ? 5 + gpsTolerance(p.position) : 5;
  if (!pin || pin.missionId !== missionId || !p.position || distance(pin, p.position) > reach) {
    throw new Error('Datangi titik misi yang sedang aktif.');
  }
  // The impostor can play decoy missions, excluded from the team score.
  p.done++;
}

export function report(g: Game, p: Player, target: Player, now: number) {
  if (p.role !== 'crew' || !target.witnesses.includes(p.id)) {
    throw new Error('Tidak ada kejadian yang bisa kamu laporkan.');
  }
  target.witnesses = [];
  g.meeting = { victimId: target.id, until: now + 45_000, votes: [] };
  for (const player of g.players) player.contact = null;
}

export function vote(g: Game, p: Player, targetId: string | null) {
  const meeting = g.meeting;
  if (!meeting || p.status !== 'active' || meeting.votes.some(v => v.id === p.id)) {
    throw new Error('Kamu tidak bisa mengirim suara sekarang.');
  }
  if (targetId !== null && (targetId === p.id || !g.players.some(q => q.id === targetId && q.status === 'active'))) {
    throw new Error('Pilih pemain aktif lain atau lewati voting.');
  }
  meeting.votes.push({ id: p.id, targetId });
}

export function tally(g: Game, now: number) {
  const meeting = g.meeting;
  if (!meeting) return;
  const active = g.players.filter(p => p.status === 'active');
  const counts = new Map<string | null, number>();
  for (const p of active) {
    const vote = meeting.votes.find(v => v.id === p.id);
    if (!vote && now < meeting.until) return;
    const target = active.find(q => q.id === vote?.targetId)?.id ?? null;
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const top = Math.max(...counts.values());
  const leaders = [...counts.keys()].filter(id => counts.get(id) === top);
  const ejected = leaders.length === 1 ? active.find(p => p.id === leaders[0]) : undefined;
  if (ejected) ejected.status = 'ghost';
  const tiedIds = !ejected && leaders.length > 1
    ? leaders.filter((id): id is string => id !== null)
    : undefined;
  g.lastVote = {
    at: now,
    outcome: ejected ? 'ejected' : leaders.length > 1 ? 'tie' : 'skip',
    targetId: ejected?.id ?? null,
    ...(tiedIds && tiedIds.length ? { tiedIds } : {}),
    skipCount: counts.get(null) ?? 0,
    voterCount: active.length,
  };
  g.meeting = null;
}
