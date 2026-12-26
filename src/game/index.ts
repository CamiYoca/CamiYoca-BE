import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { distance, gpsTolerance, zoneAt, zoneGrace } from './arena.js';
import { completeMission, currentPin, deal, report, tally, taskScore, vote } from './impostor.js';
import type { Game, Player, Settings, Team } from './types.js';

export type { Game, Mode, Settings } from './types.js';

const targetId = z.string().min(1).max(128);
const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('leave') }),
  z.strictObject({
    type: z.literal('location'),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(500).optional(),
  }),
  z.strictObject({ type: z.literal('radar') }),
  z.strictObject({ type: z.literal('tag'), targetId }),
  z.strictObject({ type: z.literal('thaw'), targetId }),
  z.strictObject({ type: z.literal('mission'), missionId: z.number().int().min(1).max(10) }),
  z.strictObject({ type: z.literal('report'), targetId }),
  z.strictObject({ type: z.literal('vote'), targetId: targetId.nullable() }),
]);

function pick<T>(items: T[]): T {
  return items[randomInt(items.length)]!;
}

export function start(ids: string[], settings: Settings, now: number): Game {
  const impostor = settings.mode === 'impostor';
  if (ids.length < 2 || ids.length > 6 || new Set(ids).size !== ids.length) {
    throw new Error('Room perlu 2 sampai 6 pemain berbeda.');
  }
  if (impostor && ids.length !== 6) throw new Error('Mode Impostor perlu enam pemain.');
  const startsAt = now + 5_000;
  const huntAt = startsAt + (impostor ? 120_000 : 60_000);
  const hunter = pick(ids);
  const vip = settings.mode === 'vip' ? pick(ids.filter(id => id !== hunter)) : null;
  const used = new Set<string>();
  return {
    settings: { ...settings }, startsAt, huntAt, endsAt: startsAt + 600_000,
    swapped: false, meeting: null, lastVote: null, result: null,
    players: ids.map(id => ({
      id,
      role: impostor ? (id === hunter ? 'impostor' : 'crew')
        : id === hunter ? 'hunter' : id === vip ? 'vip' : 'runner',
      status: 'active', exitReason: null, tags: 0, position: null, outsideSince: null,
      radarAt: null, tagReadyAt: huntAt, contact: null,
      missions: impostor ? deal(used) : [], done: 0, witnesses: [],
    })),
  };
}

function member(g: Game, id: string) {
  const p = g.players.find(q => q.id === id);
  if (!p) throw new Error('Pemain tidak ada di ronde ini.');
  return p;
}

function runner(p: Player) {
  return p.role === 'runner' || p.role === 'vip';
}

function fresh(p: Player, now: number) {
  return p.position !== null && now - p.position.at <= 6_000;
}

function radarOn(p: Player, now: number) {
  return p.status === 'active' && p.radarAt !== null && now < p.radarAt + 5_000;
}

function finish(g: Game, team: Team, reason: string, at: number) {
  g.result = { team, reason, at };
  g.meeting = null;
  for (const p of g.players) {
    p.contact = p.position = p.outsideSince = null;
    p.witnesses = [];
  }
}

function checkResult(g: Game, now: number) {
  const active = g.players.filter(p => p.status === 'active');
  if (g.settings.mode === 'impostor') {
    const impostor = g.players.find(p => p.role === 'impostor')!;
    if (impostor.status !== 'active') return finish(g, 'crew', impostor.status === 'ghost' ? 'voted' : 'impostor_out', now);
    if (impostor.tags >= 3) return finish(g, 'impostor', 'three_tags', now);
    if (!active.some(p => p.role === 'crew')) return finish(g, 'impostor', 'crew_out', now);
    const score = taskScore(g);
    if (score.done === score.total) finish(g, 'crew', 'tasks', now);
    return;
  }
  if (!active.some(p => p.role === 'hunter')) return finish(g, 'runner', 'hunters_out', now);
  if (g.settings.mode === 'vip' && !active.some(p => p.role === 'vip')) return finish(g, 'hunter', 'vip_out', now);
  if (!active.some(runner)) finish(g, 'hunter', 'runners_out', now);
}

function contactError(g: Game, p: Player, q: Player, type: 'tag' | 'thaw', now: number): string | null {
  if (g.meeting || now < g.huntAt || p.status !== 'active' || p.id === q.id) {
    return 'Aksi belum tersedia.';
  }
  if (type === 'thaw') {
    if (g.settings.mode !== 'freeze' || !runner(p) || q.status !== 'frozen') {
      return 'Pemain ini tidak perlu dicairkan.';
    }
  } else {
    if (now < p.tagReadyAt) return 'Tag masih jeda. Tunggu sebentar.';
    if (q.status !== 'active') return 'Pemain ini sudah tidak aktif.';
    const validTarget = p.role === 'hunter' ? runner(q) : p.role === 'impostor' && q.role === 'crew';
    if (!validTarget) return 'Pemain ini bukan targetmu.';
  }
  if (!fresh(p, now)) return 'Sinyal GPS kamu belum terbaru. Tunggu sebentar.';
  if (!fresh(q, now)) return 'Sinyal GPS target belum masuk. Coba lagi sebentar.';
  const dist = distance(p.position!, q.position!);
  const limit = g.settings.tagDistance + gpsTolerance(p.position!, q.position!);
  if (dist > limit) {
    const verb = type === 'tag' ? 'tag' : 'mencairkan';
    return `Terlalu jauh (${Math.max(1, Math.round(dist))} m). Dekati target untuk ${verb}.`;
  }
  return null;
}

function inReach(g: Game, p: Player, q: Player, type: 'tag' | 'thaw', now: number) {
  return contactError(g, p, q, type, now) === null;
}

function updateContact(g: Game, p: Player, now: number) {
  if (!p.contact) return;
  const { targetId, type, since } = p.contact;
  const q = member(g, targetId);
  if (!inReach(g, p, q, type, now)) {
    p.contact = null;
    return;
  }
  // Passing time alone is not proof. Both devices must refresh after the hold.
  if (Math.min(p.position!.at, q.position!.at) < since + 2_000) return;
  p.contact = null;
  if (type === 'thaw') {
    q.status = 'active';
    return;
  }
  p.tags++;
  switch (g.settings.mode) {
    case 'infection':
      q.role = 'hunter';
      break;
    case 'freeze':
      q.status = 'frozen';
      break;
    case 'impostor':
      q.status = 'ghost';
      // Remember who saw the tag, without retaining a second copy of the victim's location.
      q.witnesses = g.players.filter(w => w.role === 'crew' && w.status === 'active'
        && fresh(w, now) && distance(w.position!, q.position!) <= 5 + gpsTolerance(w.position!, q.position!)).map(w => w.id);
      p.tagReadyAt = now + 45_000;
      break;
    default:
      q.status = 'out';
      q.exitReason = 'tag';
      q.position = null;
  }
  q.contact = null;
}

function gpsDeadline(g: Game, p: Player) {
  return Math.max(g.startsAt, p.position?.at ?? 0) + 30_000;
}

// Resolve missed deadlines in order when the room has been idle between requests.
// Each earlier step consumes a deadline (swap, meeting, elimination, or end).
export function tick(g: Game, now: number): void {
  while (!g.result) {
    let next = Math.min(now, g.endsAt, g.meeting?.until ?? Infinity);
    if (g.settings.swap && !g.swapped && g.settings.mode !== 'impostor') next = Math.min(next, g.huntAt);
    for (const p of g.players) {
      if (p.status === 'left' || p.status === 'out') continue;
      next = Math.min(next, gpsDeadline(g, p));
      if (p.outsideSince !== null) next = Math.min(next, p.outsideSince + 10_000);
    }
    advance(g, next);
    if (next === now) return;
  }
}

function advance(g: Game, now: number) {
  if (now >= g.endsAt) return finish(g, g.settings.mode === 'impostor' ? 'crew' : 'runner', 'timeout', g.endsAt);
  const zone = zoneAt(g.settings, g.settings.mode, now - g.huntAt);
  for (const p of g.players) {
    if (now < g.startsAt || p.status === 'left' || p.status === 'out') continue;
    if (now >= gpsDeadline(g, p)) {
      p.status = 'left';
      p.exitReason = 'gps';
      p.position = p.contact = p.outsideSince = null;
      continue;
    }
    if (!p.position) continue;
    if (distance(p.position, zone) > zone.radius + zoneGrace(p.position)) p.outsideSince ??= now;
    else p.outsideSince = null;
    if (p.outsideSince !== null && now - p.outsideSince >= 10_000) {
      p.status = 'out';
      p.exitReason = 'zone';
      p.position = p.contact = p.outsideSince = null;
    }
  }
  if (g.settings.swap && !g.swapped && g.settings.mode !== 'impostor' && now >= g.huntAt) {
    const hunter = g.players.find(p => p.role === 'hunter' && p.status === 'active');
    const candidates = g.players.filter(p => runner(p) && p.status === 'active');
    if (hunter && candidates.length) {
      const next = pick(candidates);
      hunter.role = next.role;
      next.role = 'hunter';
    }
    g.swapped = true;
  }
  for (const p of g.players) updateContact(g, p, now);
  tally(g, now);
  checkResult(g, now);
}

export function act(g: Game, id: string, action: unknown, now: number): void {
  const parsed = actionSchema.safeParse(action);
  if (!parsed.success) throw new Error('Format aksi permainan tidak valid.');
  const a = parsed.data;
  const p = member(g, id);
  tick(g, now);
  if (g.result || p.status === 'left') throw new Error('Kamu tidak sedang bermain.');
  if (a.type === 'leave') {
    p.status = 'left';
    p.exitReason = 'leave';
    p.position = p.contact = p.outsideSince = null;
  } else if (p.status === 'out') {
    throw new Error('Kamu sudah tereliminasi.');
  } else if (a.type === 'location') {
    p.position = {
      lat: a.lat,
      lng: a.lng,
      at: now,
      ...(a.accuracy !== undefined ? { accuracy: a.accuracy } : {}),
    };
  } else if (a.type === 'vote') {
    vote(g, p, a.targetId);
  } else if (g.meeting || now < g.startsAt || p.status === 'frozen') {
    throw new Error('Aksi belum tersedia.');
  } else if (a.type === 'radar') {
    if (p.role !== 'hunter' || g.settings.mode === 'blackout' || now < g.huntAt
      || (p.radarAt !== null && now < p.radarAt + 30_000)) throw new Error('Radar tidak tersedia.');
    p.radarAt = now;
  } else if (a.type === 'tag' || a.type === 'thaw') {
    const q = member(g, a.targetId);
    const reason = contactError(g, p, q, a.type, now);
    if (reason) throw new Error(reason);
    if (p.contact?.targetId !== q.id || p.contact.type !== a.type) {
      p.contact = { type: a.type, targetId: q.id, since: now };
    }
  } else {
    if (g.settings.mode !== 'impostor' || !fresh(p, now)) throw new Error('Periksa mode dan lokasi terkini.');
    if (a.type === 'mission') completeMission(g, p, a.missionId);
    else if (p.status === 'active') report(g, p, member(g, a.targetId), now);
    else throw new Error('Arwah tidak bisa melapor.');
  }
  tick(g, now);
}

export function winners(g: Game): string[] | null {
  if (!g.result) return null;
  const team = g.result.team;
  return g.players.filter(p => p.status !== 'left' && p.status !== 'out'
    && (team === 'runner' ? runner(p) : p.role === team))
    .map(p => p.id);
}

// Build a private projection, never spread the internal players into a response.
export function view(g: Game, id: string, now: number) {
  const me = member(g, id);
  tick(g, now);
  const impostor = g.settings.mode === 'impostor';
  const playing = !g.result && me.status !== 'out' && me.status !== 'left';
  const scan = playing && radarOn(me, now);
  const phase = g.result ? 'ended' : now < g.startsAt ? 'draw' : g.meeting ? 'meeting'
    : impostor ? 'missions' : now < g.huntAt ? 'escape' : 'hunt';
  return {
    phase, now, startsAt: g.startsAt, huntAt: g.huntAt, endsAt: g.endsAt,
    zone: zoneAt(g.settings, g.settings.mode, (g.result?.at ?? now) - g.huntAt),
    players: g.players.map(p => ({
      id: p.id, status: p.status, exitReason: p.exitReason,
      ...(g.result ? { role: p.role, tags: p.tags } : {}),
    })),
    self: {
      role: me.role, tags: me.tags, outsideSince: me.outsideSince, tagReadyAt: me.tagReadyAt,
      gpsDeadline: playing ? gpsDeadline(g, me) : null,
      contact: me.contact && { ...me.contact },
      ...(playing && !impostor && me.role === 'hunter' ? {
        allies: g.players.filter(p => p.id !== me.id && p.role === 'hunter' && p.status === 'active').map(p => p.id),
      } : {}),
      ...(playing && me.role === 'hunter' && g.settings.mode !== 'blackout' ? {
        radarReadyAt: me.radarAt === null ? g.huntAt : me.radarAt + 30_000,
        radarUntil: scan ? me.radarAt! + 5_000 : null,
      } : {}),
      visible: playing && runner(me) && me.status === 'active' && g.players.some(p => radarOn(p, now)),
    },
    ...(!impostor ? {
      counts: {
        hunters: g.players.filter(p => p.status === 'active' && p.role === 'hunter').length,
        runners: g.players.filter(p => p.status === 'active' && runner(p)).length,
        totalRunners: Math.max(1, g.players.length - 1),
      },
    } : {}),
    radar: scan ? g.players.filter(p => runner(p) && p.status === 'active' && fresh(p, now))
      .map(p => ({ id: p.id, lat: p.position!.lat, lng: p.position!.lng })) : [],
    ...(impostor ? {
      tasks: taskScore(g), done: me.done, mission: playing ? currentPin(g, me) : null,
      reportable: playing && me.status === 'active' && !g.meeting
        ? g.players.filter(p => p.witnesses.includes(me.id)).map(p => p.id) : [],
      meeting: g.meeting && {
        victimId: g.meeting.victimId, until: g.meeting.until,
        voted: g.meeting.votes.some(v => v.id === id),
        votedIds: g.meeting.votes.map(v => v.id),
      },
      lastVote: g.lastVote && { ...g.lastVote },
    } : {}),
    result: g.result && { ...g.result, winners: winners(g) },
  };
}
