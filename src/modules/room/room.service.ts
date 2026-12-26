import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  act,
  start,
  tick,
  view,
  type Game,
  type Settings,
} from "../../game/index.js";
import { AppError } from "../../utils/index.js";
import type { Actor } from "../account/index.js";
import { recordRound } from "./room.repository.js";

const settingsSchema = z.strictObject({
  mode: z.enum([
    "classic",
    "infection",
    "freeze",
    "closing",
    "battle",
    "vip",
    "blackout",
    "impostor",
  ]),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radius: z.literal([50, 75, 100]),
  tagDistance: z.literal([0.3, 1, 2]),
  swap: z.boolean(),
});
type Seat = { id: string; name: string; ready: boolean; avatar: number };
export type RoomEvent =
  | { type: "updated"; code: string; now: number; origin?: string }
  | { type: "tick"; code: string; now: number }
  | {
      type: "kicked";
      code: string;
      targetId: string;
      now: number;
      origin?: string;
    }
  | {
      type: "closed";
      code: string;
      reason: "expired";
      memberIds: string[];
    };
type Room = {
  code: string;
  hostId: string;
  settings: Settings;
  members: Seat[];
  updated: number;
  finalNotified?: boolean;
  next?: Room;
  round?: { id: string; game: Game; saved: boolean; pending?: Promise<void> };
};
function radarActive(game: Game, now: number) {
  return game.players.some(
    (p) =>
      p.status === "active" && p.radarAt !== null && now < p.radarAt + 5000,
  );
}
function gameFingerprint(game: Game) {
  return JSON.stringify({
    result: game.result?.at ?? null,
    meeting: game.meeting
      ? { v: game.meeting.victimId, n: game.meeting.votes.length }
      : null,
    swapped: game.swapped,
    players: game.players.map((p) => [
      p.id,
      p.role,
      p.status,
      p.tags,
      p.done,
      p.outsideSince !== null,
      p.contact?.targetId ?? null,
      p.witnesses.length,
    ]),
  });
}
function seat({ id, name }: Actor, members: Seat[] = []): Seat {
  const free = [0, 1, 2, 3, 4, 5].filter(
    (n) => !members.some((m) => m.avatar === n),
  );
  return { id, name, ready: false, avatar: free[randomInt(free.length)] };
}
function rule<T>(fn: () => T) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof Error && err.constructor === Error)
      throw new AppError(err.message, 409);
    throw err;
  }
}
function parseSettings(input: unknown) {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) throw new AppError("Pengaturan room tidak valid.");
  return parsed.data;
}
async function flush(room: Room) {
  const round = room.round;
  if (!round?.game.result || round.saved) return;
  round.pending ??= recordRound(round.id, round.game)
    .then(() => {
      round.saved = true;
    })
    .finally(() => {
      round.pending = undefined;
    });
  await round.pending;
}
export class Rooms {
  private rooms = new Map<string, Room>();
  private active = new Map<string, string>();
  private listeners = new Set<(event: RoomEvent) => void>();
  onEvent(listener: (event: RoomEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit(event: RoomEvent) {
    for (const listener of this.listeners) listener(event);
  }
  memberIds(code: string) {
    const room = this.rooms.get(code.toUpperCase());
    return room ? room.members.map((m) => m.id) : [];
  }
  hasMember(code: string, id: string) {
    const room = this.rooms.get(code.toUpperCase());
    return Boolean(room?.members.some((m) => m.id === id));
  }
  async snapshotFor(code: string, id: string, now = Date.now()) {
    const room = this.rooms.get(code.toUpperCase());
    if (!room || !room.members.some((m) => m.id === id)) return null;
    return this.snapshot(room, id, now);
  }
  private release(room: Room, id: string) {
    if (this.active.get(id) === room.code) this.active.delete(id);
  }
  private update(room: Room, now: number) {
    if (!room.round) return;
    tick(room.round.game, now);
    for (const player of room.round.game.players) {
      if (room.round.game.result || player.status === "left")
        this.release(room, player.id);
    }
  }
  async sweep(now = Date.now()) {
    for (const room of [...this.rooms.values()]) {
      this.update(room, now);
      if (!room.round && now - room.updated > 30 * 60000) {
        const memberIds = room.members.map((m) => m.id);
        for (const member of room.members) this.release(room, member.id);
        this.rooms.delete(room.code);
        this.emit({
          type: "closed",
          code: room.code,
          reason: "expired",
          memberIds,
        });
      } else if (room.round?.game.result) {
        await flush(room);
        if (!room.finalNotified) {
          room.finalNotified = true;
          this.emit({ type: "updated", code: room.code, now });
        }
        if (now - room.round.game.result.at > 5 * 60000)
          this.rooms.delete(room.code);
      } else if (room.round) {
        this.emit({ type: "tick", code: room.code, now });
      }
    }
  }
  private async snapshot(room: Room, id: string, now: number) {
    this.update(room, now);
    const game = room.round ? view(room.round.game, id, now) : null;
    await flush(room);
    return {
      code: room.code,
      hostId: room.hostId,
      settings: room.settings,
      members: room.members,
      roundId: room.round?.id ?? null,
      game,
    };
  }
  private free(id: string) {
    if (this.active.has(id))
      throw new AppError("Keluar dari room sebelumnya dahulu.", 409);
  }
  create(actor: Actor, input: unknown, now = Date.now()) {
    return this.snapshot(this.open(actor, input, now), actor.id, now);
  }
  async current({ id }: Actor, now = Date.now()) {
    const code = this.active.get(id);
    const room = code && this.rooms.get(code);
    if (!room) return { code: null };
    const state = await this.snapshot(room, id, now);
    return this.active.get(id) === room.code ? state : { code: null };
  }
  private open(actor: Actor, input: unknown, now: number) {
    this.free(actor.id);
    if (this.rooms.size >= 500) throw new AppError("Server penuh.", 503);
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    let code: string;
    do {
      code = Array.from(
        { length: 4 },
        () => alphabet[randomInt(alphabet.length)],
      ).join("");
    } while (this.rooms.has(code));
    const room: Room = {
      code,
      hostId: actor.id,
      members: [{ ...seat(actor), ready: true }],
      settings: parseSettings(input),
      updated: now,
    };
    this.rooms.set(code, room);
    this.active.set(actor.id, code);
    return room;
  }
  async handle(
    actor: Actor,
    code: string,
    op: string,
    body: unknown,
    now = Date.now(),
    origin?: string,
  ) {
    const room = this.rooms.get(code.toUpperCase());
    if (!room) throw new AppError("Room tidak ditemukan.", 404);
    this.update(room, now);
    const id = actor.id;
    let member = room.members.find((m) => m.id === id);
    let joinedNow = false;
    if (op === "join" && !member) {
      this.free(id);
      if (room.round || room.members.length >= 6)
        throw new AppError("Room sudah mulai atau penuh.", 409);
      member = seat(actor, room.members);
      room.members.push(member);
      this.active.set(id, room.code);
      joinedNow = true;
    }
    if (!member) throw new AppError("Kamu bukan anggota room.", 403);
    member.name = actor.name;
    if (op === "rematch") {
      if (!room.round?.game.result)
        throw new AppError("Ronde belum selesai.", 409);
      await flush(room);
      if (!room.next) {
        room.next = this.open(actor, room.settings, now);
        room.next.members[0].avatar = member.avatar;
      }
      const next = room.next;
      if (this.rooms.get(next.code) !== next || next.round)
        throw new AppError("Lobi berikutnya sudah ditutup.", 409);
      let joinedNext = false;
      if (!next.members.some((m) => m.id === id)) {
        this.free(id);
        if (next.members.length >= 6) throw new AppError("Room penuh.", 409);
        const joining = seat(actor, next.members);
        if (!next.members.some((m) => m.avatar === member.avatar))
          joining.avatar = member.avatar;
        next.members.push(joining);
        this.active.set(id, next.code);
        joinedNext = true;
      }
      const snap = await this.snapshot(next, id, now);
      if (joinedNext)
        this.emit({ type: "updated", code: next.code, now, origin });
      return snap;
    }
    const host = room.hostId === id;
    if (["start", "settings", "kick"].includes(op) && !host)
      throw new AppError("Hanya host yang bisa melakukan ini.", 403);
    let notifyUpdate = joinedNow;
    let kickedTarget: string | null = null;
    if (room.round) {
      const game = room.round.game;
      if (op === "action" || op === "leave") {
        if (game.result) {
          await flush(room);
          throw new AppError("Ronde sudah selesai.", 409);
        }
        const isLocation =
          op === "action" &&
          typeof body === "object" &&
          body !== null &&
          (body as { type?: unknown }).type === "location";
        const before = isLocation ? gameFingerprint(game) : "";
        rule(() =>
          act(
            game,
            id,
            op === "leave" ? { type: "leave" } : (body ?? null),
            now,
          ),
        );
        if (
          !isLocation ||
          gameFingerprint(game) !== before ||
          radarActive(game, now)
        ) {
          notifyUpdate = true;
        }
      } else if (op !== "get") throw new AppError("Ronde sudah dimulai.", 409);
    } else {
      switch (op) {
        case "action":
          throw new AppError("Ronde belum dimulai.", 409);
        case "ready": {
          const parsed = z.strictObject({ ready: z.boolean() }).safeParse(body);
          if (!parsed.success) throw new AppError("Status siap tidak valid.");
          member.ready = parsed.data.ready;
          notifyUpdate = true;
          break;
        }
        case "settings":
          room.settings = parseSettings(body);
          for (const m of room.members) m.ready = m.id === id;
          notifyUpdate = true;
          break;
        case "kick":
        case "leave": {
          const target =
            op === "leave"
              ? id
              : z.strictObject({ targetId: z.string() }).safeParse(body).data
                  ?.targetId;
          if (
            !target ||
            !room.members.some((m) => m.id === target) ||
            (op === "kick" && target === id)
          )
            throw new AppError("Pemain tidak valid.");
          this.release(room, target);
          room.members = room.members.filter((m) => m.id !== target);
          if (!room.members.length) this.rooms.delete(room.code);
          else if (target === room.hostId) {
            room.hostId = room.members[0].id;
            room.members[0].ready = true;
          }
          if (op === "kick") {
            kickedTarget = target;
            notifyUpdate = true;
          } else {
            if (room.members.length)
              this.emit({ type: "updated", code: room.code, now, origin });
            return { left: true };
          }
          break;
        }
        case "start":
          if (room.members.some((m) => !m.ready))
            throw new AppError("Tunggu seluruh pemain siap.", 409);
          room.round = {
            id: randomUUID(),
            game: rule(() =>
              start(
                room.members.map((m) => m.id),
                room.settings,
                now,
              ),
            ),
            saved: false,
          };
          room.finalNotified = false;
          notifyUpdate = true;
          break;
      }
    }
    room.updated = now;
    const snap = await this.snapshot(room, id, now);
    if (kickedTarget) {
      this.emit({
        type: "kicked",
        code: room.code,
        targetId: kickedTarget,
        now,
        origin,
      });
    }
    if (notifyUpdate) {
      if (room.round?.game.result) room.finalNotified = true;
      this.emit({ type: "updated", code: room.code, now, origin });
    }
    return snap;
  }
}
