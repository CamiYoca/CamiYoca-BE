import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import {
  io as connectClient,
  type Socket as ClientSocket,
} from "socket.io-client";
import { createApp } from "../src/app.js";
import { db } from "../src/config/index.js";
import { attachRealtime, Rooms, type Actor } from "../src/modules/index.js";
import { AppError } from "../src/utils/index.js";

const settings = {
  mode: "classic",
  lat: -6.2,
  lng: 106.8,
  radius: 50,
  tagDistance: 1,
  swap: false,
};

type Ack =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; message: string };

function rpc(socket: ClientSocket, event: string, payload?: unknown) {
  return new Promise<Ack>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout on ${event}`)),
      5000,
    );
    const done = (res: Ack) => {
      clearTimeout(timer);
      resolve(res);
    };
    if (payload === undefined) socket.emit(event, done);
    else socket.emit(event, payload, done);
  });
}

function nextEvent<T = Record<string, unknown>>(
  socket: ClientSocket,
  event: string,
) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timeout waiting for ${event}`));
    }, 5000);
    const onEvent = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(event, onEvent);
  });
}

function openSocket(url: string, token?: string) {
  return new Promise<ClientSocket>((resolve, reject) => {
    const socket = connectClient(url, {
      transports: ["websocket"],
      reconnection: false,
      auth: token ? { token } : {},
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Connect timeout"));
    }, 5000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });
}

test("WebSocket rejects missing/invalid token and pushes real-time lobby, kick, private start, and tick updates", async (t) => {
  const rooms = new Rooms();
  const actors: Record<string, Actor> = {
    host: { id: "u-host", name: "Biru", email: "host@example.test" },
    guest: { id: "u-guest", name: "Hijau", email: "guest@example.test" },
    stranger: {
      id: "u-stranger",
      name: "Merah",
      email: "stranger@example.test",
    },
  };
  const server = createServer(createApp(rooms));
  const realtime = attachRealtime(server, rooms, undefined, async (token) => {
    const found = actors[token];
    if (!found) throw new AppError("Sesi tidak valid.", 401);
    return found;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const sockets: ClientSocket[] = [];
  t.after(async () => {
    for (const s of sockets) s.close();
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  await assert.rejects(() => openSocket(url));
  await assert.rejects(() => openSocket(url, "wrong-token"));

  const host = await openSocket(url, "host");
  const guest = await openSocket(url, "guest");
  const stranger = await openSocket(url, "stranger");
  sockets.push(host, guest, stranger);

  const created = await rpc(host, "room:create", settings);
  assert.equal(created.ok, true);
  const code = String(created.data.code);
  assert.match(code, /^[A-Z]{4}$/);

  const forbidden = await rpc(stranger, "room:get", { code });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.status, 403);

  const hostSeesJoin = nextEvent(host, "room:state");
  const joined = await rpc(guest, "room:join", { code });
  assert.equal(joined.ok, true);
  const pushedJoin = await hostSeesJoin;
  assert.equal((pushedJoin.members as unknown[]).length, 2);

  const kickedNotice = nextEvent<{ code: string; message: string }>(
    guest,
    "room:kicked",
  );
  const kicked = await rpc(host, "room:kick", { code, targetId: "u-guest" });
  assert.equal(kicked.ok, true);
  assert.equal((await kickedNotice).code, code);

  const hostSeesRejoin = nextEvent(host, "room:state");
  assert.equal((await rpc(guest, "room:join", { code })).ok, true);
  await hostSeesRejoin;

  const hostSeesReady = nextEvent(host, "room:state");
  const readyRes = await rpc(guest, "room:ready", { code, ready: true });
  assert.equal(readyRes.ok, true);
  const readyPush = await hostSeesReady;
  assert.equal(
    (readyPush.members as Array<{ id: string; ready: boolean }>).every(
      (m) => m.ready,
    ),
    true,
  );

  const guestSeesStart = nextEvent<{
    game: {
      phase: string;
      self: { role: string };
      players: Array<Record<string, unknown>>;
    };
  }>(guest, "room:state");
  const started = await rpc(host, "room:start", { code });
  assert.equal(started.ok, true);
  const guestStart = await guestSeesStart;
  assert.equal(guestStart.game.phase, "draw");
  assert.ok(!("role" in guestStart.game.players[0]));
  assert.ok(!("role" in guestStart.game.players[1]));
  const hostRole = (started.data.game as { self: { role: string } }).self.role;
  assert.notEqual(hostRole, guestStart.game.self.role);

  const hostTick = nextEvent<{ game: { now: number } }>(host, "room:state");
  const guestTick = nextEvent<{ game: { now: number } }>(guest, "room:state");
  await rooms.sweep(Date.now() + 1000);
  assert.ok((await hostTick).game.now > 0);
  assert.ok((await guestTick).game.now > 0);
});

test(
  "WebSocket end-to-end round result push, DB persistence, and real-time rematch",
  { skip: !process.env.DATABASE_URL },
  async (t) => {
    const prefix = "ws-test-" + randomUUID();
    const rooms = new Rooms();
    const verifier = async (token: string) => {
      if (!["host", "guest"].includes(token))
        throw new AppError("invalid", 401);
      return { uid: prefix + token, email: token + "@example.test" };
    };
    const server = createServer(createApp(rooms, verifier));
    const realtime = attachRealtime(server, rooms, verifier);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const sockets: ClientSocket[] = [];
    t.after(async () => {
      for (const s of sockets) s.close();
      await realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const ids = (
        await db.msUser.findMany({ where: { uid: { startsWith: prefix } } })
      ).map((u) => u.id);
      const rounds = (
        await db.trResult.findMany({ where: { userId: { in: ids } } })
      ).map((row) => row.roundId);
      await db.trResult.deleteMany({ where: { userId: { in: ids } } });
      await db.trRound.deleteMany({ where: { id: { in: rounds } } });
      await db.msUser.deleteMany({ where: { id: { in: ids } } });
      await db.$disconnect();
    });

    const host = await openSocket(url, "host");
    const guest = await openSocket(url, "guest");
    sockets.push(host, guest);

    const created = await rpc(host, "room:create", settings);
    assert.equal(created.ok, true);
    const code = String(created.data.code);

    const joined = await rpc(guest, "room:join", { code });
    assert.equal(joined.ok, true);
    assert.equal(JSON.stringify(joined.data).includes("example.test"), false);

    assert.equal(
      (await rpc(guest, "room:ready", { code, ready: true })).ok,
      true,
    );
    const started = await rpc(host, "room:start", { code });
    assert.equal(started.ok, true);
    const roundId = String(started.data.roundId);

    const loc = await rpc(guest, "room:action", {
      code,
      action: { type: "location", lat: -6.2, lng: 106.8 },
    });
    assert.equal(loc.ok, true);

    const hostSeesResult = nextEvent<{
      game: { result: { winners: string[] } | null };
    }>(host, "room:state");
    const left = await rpc(guest, "room:leave", { code });
    assert.equal(left.ok, true);
    const ended = await hostSeesResult;
    assert.ok(ended.game.result);
    assert.equal(ended.game.result.winners.length, 1);
    assert.equal(await db.trResult.count({ where: { roundId } }), 2);

    const hostRematch = await rpc(host, "room:rematch", { code });
    assert.equal(hostRematch.ok, true);
    const nextCode = String(hostRematch.data.code);
    assert.notEqual(nextCode, code);

    const hostSeesGuestRematch = nextEvent<{
      code: string;
      members: unknown[];
    }>(host, "room:state");
    const guestRematch = await rpc(guest, "room:rematch", { code });
    assert.equal(guestRematch.ok, true);
    assert.equal(guestRematch.data.code, nextCode);
    const pushedRematch = await hostSeesGuestRematch;
    assert.equal(pushedRematch.code, nextCode);
    assert.equal(pushedRematch.members.length, 2);
  },
);
