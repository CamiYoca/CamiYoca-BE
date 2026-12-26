import type { Point } from './arena.js';

export type Mode = 'classic' | 'infection' | 'freeze' | 'closing' | 'battle' | 'vip' | 'blackout' | 'impostor';

export interface Settings extends Point {
  mode: Mode;
  radius: 50 | 75 | 100;
  tagDistance: 0.3 | 1 | 2;
  swap: boolean;
}

export type Team = 'hunter' | 'runner' | 'impostor' | 'crew';

export interface Position extends Point {
  at: number;
  accuracy?: number;
}

export interface Player {
  id: string;
  role: Team | 'vip';
  status: 'active' | 'frozen' | 'out' | 'left' | 'ghost';
  exitReason: 'gps' | 'zone' | 'tag' | 'leave' | null;
  tags: number;
  position: Position | null;
  outsideSince: number | null;
  radarAt: number | null;
  tagReadyAt: number;
  contact: { type: 'tag' | 'thaw'; targetId: string; since: number } | null;
  missions: number[];
  done: number;
  witnesses: string[];
}

export interface Game {
  settings: Settings;
  players: Player[];
  startsAt: number;
  huntAt: number;
  endsAt: number;
  swapped: boolean;
  meeting: {
    victimId: string;
    until: number;
    votes: { id: string; targetId: string | null }[];
  } | null;
  lastVote: {
    at: number;
    outcome: 'tie' | 'skip' | 'ejected';
    targetId: string | null;
    tiedIds?: string[];
    skipCount?: number;
    voterCount?: number;
  } | null;
  result: { team: Team; reason: string; at: number } | null;
}
