import assert from 'node:assert/strict';
import test from 'node:test';
import { act, start, tick, view, winners } from './index.js';
import { distance, zoneAt } from './arena.js';
import type { Game, Mode, Player, Settings } from './types.js';

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const origin = { lat: -6.2, lng: 106.8 };
const settings: Settings = { ...origin, mode: 'classic', radius: 100, tagDistance: 1, swap: false };
const fix = { ...origin, type: 'location' };

function updateAll(g: Game, now: number) {
  for (const p of g.players) {
    if (!g.result && p.status !== 'left' && p.status !== 'out') act(g, p.id, fix, now);
  }
}

function setup(mode: Mode, count = 6, swap = false) {
  const g = start(ids.slice(0, count), { ...settings, mode, swap }, 0);
  for (let t = g.startsAt; t <= g.huntAt; t += 20_000) updateAll(g, t);
  const hunter = g.players.find(p => p.role === 'hunter' || p.role === 'impostor')!;
  const others = g.players.filter(p => p !== hunter);
  return { g, hunter, others, target: others[0]!, now: g.huntAt };
}

function hold(g: Game, p: Player, q: Player, now: number, type = 'tag') {
  act(g, p.id, { type, targetId: q.id }, now);
  act(g, p.id, fix, now + 2_000);
  act(g, q.id, fix, now + 2_000);
}

test('room limits, strict action validation, membership and role swap', () => {
  assert.throws(() => start(['a', 'a'], settings, 0));
  assert.throws(() => start([...ids, 'g'], settings, 0));
  assert.throws(() => start(['a', 'b'], { ...settings, mode: 'impostor' }, 0));
  const g = start(['a', 'b'], { ...settings, swap: true }, 0);
  const first = g.players.find(p => p.role === 'hunter')!;
  assert.throws(() => view(g, 'stranger', 0));
  assert.throws(() => act(g, first.id, { ...fix, lat: -91 }, 0));
  assert.throws(() => act(g, first.id, { ...fix, at: 10_000 }, 0));
  assert.throws(() => act(g, first.id, { type: 'radar' }, 0));
  assert.equal(view(g, first.id, 4_999).phase, 'draw');
  for (let t = 5_000; t < g.huntAt; t += 20_000) updateAll(g, t);
  assert.equal(view(g, first.id, 64_999).phase, 'escape');
  assert.equal(first.role, 'hunter');
  assert.equal(view(g, first.id, 65_000).phase, 'hunt');
  assert.equal(first.role, 'runner');
  tick(g, 65_001);
  assert.equal(first.role, 'runner');
});

test('private radar visibility lasts 5s, cooldown begins at press and lasts 30s', () => {
  const { g, hunter, target, now } = setup('vip');
  assert.throws(() => act(g, target.id, { type: 'radar' }, now));
  assert.deepEqual(view(g, hunter.id, now).radar, []);
  act(g, hunter.id, { type: 'radar' }, now);
  updateAll(g, now + 3_000);
  const during = view(g, hunter.id, now + 4_999);
  assert.equal(during.radar.length, 5);
  assert.equal(during.players.some(p => p.role), false);
  assert.equal(JSON.stringify(during).includes('"vip"'), false);
  const runner = view(g, target.id, now + 4_999);
  assert.deepEqual(runner.radar, []);
  assert.equal(runner.self.visible, true);
  assert.deepEqual(view(g, hunter.id, now + 5_000).radar, []);
  assert.equal(view(g, target.id, now + 5_000).self.visible, false);
  assert.throws(() => act(g, hunter.id, { type: 'radar' }, now + 29_999));
  act(g, hunter.id, { type: 'radar' }, now + 30_000);
  assert.deepEqual(view(g, hunter.id, now + 30_000).radar, []); // stale locations
});

test('Blackout disables radar and requires a fresh continuous 2s tag', () => {
  const { g, hunter, target, now } = setup('blackout', 2);
  const tag = { type: 'tag', targetId: target.id };
  assert.throws(() => act(g, hunter.id, { type: 'radar' }, now));
  assert.throws(() => act(g, target.id, { ...tag, targetId: hunter.id }, now));
  act(g, hunter.id, tag, now);
  act(g, target.id, { ...fix, lat: origin.lat + 0.0001 }, now + 1_999);
  assert.equal(hunter.contact, null);
  act(g, target.id, fix, now + 2_000);
  act(g, hunter.id, fix, now + 2_000);
  act(g, hunter.id, tag, now + 2_000);
  tick(g, now + 4_000);
  assert.equal(winners(g), null);
  act(g, hunter.id, fix, now + 4_000);
  assert.equal(winners(g), null);
  act(g, target.id, fix, now + 4_000);
  assert.deepEqual(winners(g), [hunter.id]);
  assert.equal(hunter.tags, 1);
  assert.ok(g.players.every(p => p.position === null));
  assert.throws(() => act(g, hunter.id, tag, now + 4_001));
});

test('infection converts runners, freeze can be undone, VIP capture ends a round', () => {
  const infection = setup('infection', 3);
  hold(infection.g, infection.hunter, infection.target, infection.now);
  assert.equal(infection.target.role, 'hunter');
  updateAll(infection.g, infection.now + 2_000);
  hold(infection.g, infection.target, infection.others[1]!, infection.now + 2_000);
  assert.equal(infection.g.result?.team, 'hunter');
  const freeze = setup('freeze', 3);
  hold(freeze.g, freeze.hunter, freeze.target, freeze.now);
  assert.equal(freeze.target.status, 'frozen');
  updateAll(freeze.g, freeze.now + 2_000);
  hold(freeze.g, freeze.others[1]!, freeze.target, freeze.now + 2_000, 'thaw');
  assert.equal(freeze.target.status, 'active');
  const vip = setup('vip');
  hold(vip.g, vip.hunter, vip.others.find(p => p.role === 'vip')!, vip.now);
  assert.equal(vip.g.result?.reason, 'vip_out');
});

test('zone countdown resets on return, elimination after 10s, GPS forfeits after 30s', () => {
  const { g, hunter, target, now } = setup('classic', 3);
  const outside = { ...fix, lat: origin.lat + 0.001 };
  act(g, target.id, outside, now);
  act(g, target.id, fix, now + 9_999);
  assert.equal(target.outsideSince, null);
  act(g, target.id, outside, now + 10_000);
  tick(g, now + 20_000);
  assert.equal(target.exitReason, 'zone');
  act(g, hunter.id, fix, now + 29_999);
  tick(g, now + 30_000);
  assert.equal(g.players.some(p => p.exitReason === 'gps'), true);
  assert.deepEqual(winners(g), [hunter.id]);
});

test('a late poll preserves the first decisive zone or GPS deadline before timeout', () => {
  const { g, hunter, target, now } = setup('classic', 2);
  act(g, target.id, { ...fix, lat: origin.lat + 0.001 }, now);
  tick(g, g.endsAt + 1_000);
  assert.equal(target.exitReason, 'zone');
  assert.equal(g.result?.at, now + 10_000);
  assert.deepEqual(winners(g), [hunter.id]);

  const game = setup('classic', 2);
  act(game.g, game.hunter.id, fix, game.now + 8_000);
  tick(game.g, game.g.endsAt);
  assert.equal(game.target.exitReason, 'gps');
  assert.equal(game.g.result?.at, game.now + 30_000);
  assert.deepEqual(winners(game.g), [game.hunter.id]);
});

test('closing contracts twice and battle also shifts the center', () => {
  assert.equal(zoneAt(settings, 'closing', 0).radius, 100);
  assert.equal(zoneAt(settings, 'closing', 190_000).moving, true);
  assert.equal(zoneAt(settings, 'closing', 210_000).radius, 80);
  assert.equal(zoneAt(settings, 'closing', 390_000).radius, 60);
  const final = zoneAt(settings, 'battle', 390_000);
  assert.equal(Math.round(final.radius), 58);
  assert.ok(distance(final, origin) > 5);
  assert.equal(final.moving, false);
});

test('Impostor missions are assigned privately and require proximity even as a ghost', () => {
  const { g, hunter, target, now } = setup('impostor');
  assert.equal(new Set(g.players.map(p => [...p.missions].sort().join())).size, 6);
  for (const p of g.players) assert.equal(new Set(p.missions).size, 5);
  hold(g, hunter, target, now);
  assert.equal(target.status, 'ghost');
  const state = view(g, target.id, now + 2_000);
  assert.deepEqual(state.tasks, { done: 0, total: 25 });
  assert.equal(JSON.stringify(state).includes('"impostor"'), false);
  const { missionId, lat, lng } = state.mission!;
  const complete = { type: 'mission', missionId };
  assert.throws(() => act(g, target.id, complete, now + 2_000));
  act(g, target.id, { type: 'location', lat, lng }, now + 2_000);
  act(g, target.id, complete, now + 2_000);
  assert.throws(() => act(g, target.id, complete, now + 2_000));
  assert.equal(view(g, target.id, now + 2_000).tasks?.done, 1);
});

test('report and private voting exclude ghost, duplicate votes and self-votes', () => {
  const { g, hunter, target, others, now } = setup('impostor');
  hold(g, hunter, target, now);
  const voter = others[1]!;
  const at = now + 2_000;
  act(g, voter.id, { type: 'report', targetId: target.id }, at);
  const vote = { type: 'vote', targetId: hunter.id };
  assert.equal(view(g, voter.id, at).players.length, 6);
  assert.throws(() => act(g, target.id, vote, at));
  assert.throws(() => act(g, voter.id, { ...vote, targetId: voter.id }, at));
  assert.throws(() => act(g, voter.id, { ...vote, targetId: target.id }, at));
  act(g, voter.id, vote, at);
  assert.throws(() => act(g, voter.id, vote, at));
  assert.equal(view(g, hunter.id, at).meeting?.voted, false);
  for (const p of others.slice(2)) act(g, p.id, vote, at);
  act(g, hunter.id, { type: 'vote', targetId: null }, at);
  assert.equal(g.result?.reason, 'voted');
  assert.equal(winners(g)?.length, 5);
});

test('only witnesses at tag time can report, and the server stores no incident coordinates', () => {
  const { g, hunter, target, others, now } = setup('impostor');
  const witness = others[1]!;
  const late = others[2]!;
  act(g, late.id, { ...fix, lat: origin.lat + 0.0001 }, now);
  hold(g, hunter, target, now);
  const at = now + 2_000;
  act(g, late.id, fix, at);
  assert.deepEqual(view(g, witness.id, at).reportable, [target.id]);
  for (const p of [hunter, target, late]) {
    const state = view(g, p.id, at);
    assert.deepEqual(state.reportable, []);
    assert.equal(JSON.stringify(state).includes('witnesses'), false);
    assert.throws(() => act(g, p.id, { type: 'report', targetId: target.id }, at));
  }
  assert.equal('incident' in target, false);
  act(g, witness.id, { type: 'report', targetId: target.id }, at);
  assert.deepEqual(target.witnesses, []);
  assert.deepEqual(view(g, witness.id, at).reportable, []);
});

test('tagged and zone-eliminated runners cannot collect a team win or see radar', () => {
  const { g, hunter, target, others, now } = setup('classic', 4);
  const eliminated = others[1]!;
  const survivor = others[2]!;
  hold(g, hunter, target, now);
  act(g, eliminated.id, { ...fix, lat: origin.lat + 0.001 }, now + 2_000);
  act(g, hunter.id, { type: 'radar' }, now + 2_000);
  assert.deepEqual(view(g, target.id, now + 2_000).radar, []);
  assert.throws(() => act(g, target.id, fix, now + 2_000));
  tick(g, now + 12_000);
  assert.equal(eliminated.exitReason, 'zone');
  act(g, hunter.id, { type: 'leave' }, now + 12_001);
  assert.deepEqual(winners(g), [survivor.id]);
});

test('skipped voting resumes play, 45s tag cooldown, third tag wins', () => {
  const { g, hunter, target, others, now } = setup('impostor');
  hold(g, hunter, target, now);
  const at = now + 2_000;
  act(g, others[1]!.id, { type: 'report', targetId: target.id }, at);
  for (const p of g.players.filter(p => p !== target)) act(g, p.id, { type: 'vote', targetId: null }, at);
  assert.equal(g.lastVote?.outcome, 'skip');
  assert.throws(() => act(g, hunter.id, { type: 'tag', targetId: others[1]!.id }, at));
  for (const i of [1, 2]) {
    const t = hunter.tagReadyAt;
    updateAll(g, t - 24_000);
    updateAll(g, t);
    hold(g, hunter, others[i]!, t);
  }
  assert.deepEqual(winners(g), [hunter.id]);
});

test('tie keeps all active voters in play and a reported incident cannot be reused', () => {
  const { g, hunter, target, others, now } = setup('impostor');
  hold(g, hunter, target, now);
  const at = now + 2_000;
  const report = { type: 'report', targetId: target.id };
  act(g, others[1]!.id, report, at);
  const voters = [hunter, ...others.slice(1)];
  const ballots = [others[1]!.id, hunter.id, hunter.id, others[1]!.id, null];
  voters.forEach((p, i) => act(g, p.id, { type: 'vote', targetId: ballots[i] }, at));
  assert.equal(g.lastVote?.outcome, 'tie');
  assert.equal(voters.every(p => p.status === 'active'), true);
  assert.throws(() => act(g, others[1]!.id, report, at));
});

test('only 25 crew tasks end the round, not an impostor decoy', () => {
  const { g, hunter, others, now } = setup('impostor');
  for (const p of [hunter, ...others]) {
    for (const missionId of p.missions) {
      const { lat, lng } = view(g, p.id, now).mission!;
      act(g, p.id, { type: 'location', lat, lng }, now);
      act(g, p.id, { type: 'mission', missionId }, now);
    }
    if (p === hunter) assert.equal(view(g, p.id, now).tasks?.done, 0);
  }
  assert.equal(g.result?.reason, 'tasks');
  assert.equal(winners(g)?.length, 5);
});

test('timeout and explicit leave each finish once and clean up locations', () => {
  const { g, hunter, now } = setup('classic');
  act(g, hunter.id, { type: 'leave' }, now);
  assert.equal(g.result?.reason, 'hunters_out');
  assert.equal(winners(g)?.length, 5);
  assert.ok(g.players.every(p => p.position === null));
  const game = setup('impostor').g;
  for (let t = game.huntAt + 20_000; t < game.endsAt; t += 20_000) updateAll(game, t);
  tick(game, game.endsAt);
  assert.deepEqual(game.result, { team: 'crew', reason: 'timeout', at: game.endsAt });
});

test('GPS accuracy tolerance makes outdoor 0.3 m tags playable while capping spoofed accuracy', () => {
  const g = start(['a', 'b'], { ...settings, tagDistance: 0.3 }, 0);
  for (let t = g.startsAt; t <= g.huntAt; t += 20_000) updateAll(g, t);
  const hunter = g.players.find(p => p.role === 'hunter')!;
  const runnerPlayer = g.players.find(p => p.role === 'runner')!;
  const now = g.huntAt;

  // ~3.5 m apart with realistic outdoor phone GPS accuracy (5 m each) -> allowed.
  const near35 = { type: 'location', lat: origin.lat + 0.0000315, lng: origin.lng, accuracy: 5 };
  act(g, hunter.id, { ...fix, accuracy: 5 }, now);
  act(g, runnerPlayer.id, near35, now);
  act(g, hunter.id, { type: 'tag', targetId: runnerPlayer.id }, now);
  assert.equal(hunter.contact?.targetId, runnerPlayer.id);

  // ~11 m apart even with spoofed accuracy=500 -> rejected with clear distance reason.
  const far11 = { type: 'location', lat: origin.lat + 0.0001, lng: origin.lng, accuracy: 500 };
  act(g, hunter.id, { ...fix, accuracy: 500 }, now + 1_000);
  act(g, runnerPlayer.id, far11, now + 1_000);
  assert.equal(hunter.contact, null);
  assert.throws(
    () => act(g, hunter.id, { type: 'tag', targetId: runnerPlayer.id }, now + 1_000),
    /Terlalu jauh \(\d+ m\)/,
  );
});

test('Infection exposes accurate counts and hunter allies without leaking roles in players[]', () => {
  const { g, hunter, target, others, now } = setup('infection', 4);
  const before = view(g, hunter.id, now);
  assert.deepEqual(before.counts, { hunters: 1, runners: 3, totalRunners: 3 });
  assert.deepEqual(before.self.allies, []);
  hold(g, hunter, target, now);
  const after = view(g, hunter.id, now + 2_000);
  assert.deepEqual(after.counts, { hunters: 2, runners: 2, totalRunners: 3 });
  assert.deepEqual(after.self.allies, [target.id]);
  assert.equal(after.players.some(p => 'role' in p), false);
  // Runner does not see allies
  const runnerView = view(g, others[1]!.id, now + 2_000);
  assert.equal('allies' in runnerView.self, false);
});

test('Impostor meeting exposes votedIds and tie metadata without leaking ballot targets', () => {
  const { g, hunter, target, others, now } = setup('impostor');
  hold(g, hunter, target, now);
  const at = now + 2_000;
  act(g, others[1]!.id, { type: 'report', targetId: target.id }, at);
  act(g, others[1]!.id, { type: 'vote', targetId: hunter.id }, at);
  const mid = view(g, hunter.id, at);
  assert.deepEqual(mid.meeting?.votedIds, [others[1]!.id]);
  assert.equal(mid.meeting?.votedIds.includes(hunter.id), false);
  assert.equal('votes' in (mid.meeting ?? {}), false);
  assert.equal('targetId' in (mid.meeting ?? {}), false);
  act(g, hunter.id, { type: 'vote', targetId: others[1]!.id }, at);
  act(g, others[2]!.id, { type: 'vote', targetId: hunter.id }, at);
  act(g, others[3]!.id, { type: 'vote', targetId: others[1]!.id }, at);
  act(g, others[4]!.id, { type: 'vote', targetId: null }, at);
  assert.equal(g.lastVote?.outcome, 'tie');
  assert.equal(g.lastVote?.tiedIds?.length, 2);
  assert.equal(g.lastVote?.voterCount, 5);
  assert.equal(g.lastVote?.skipCount, 1);
});
