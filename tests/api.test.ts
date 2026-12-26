import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createApp } from "../src/app.js";
import { db } from "../src/config/index.js";
import { defaultDisplayName } from "../src/modules/account/account.service.js";
import { roomRouter, Rooms } from "../src/modules/index.js";
import { AppError } from "../src/utils/index.js";
const settings = {
  mode: "classic",
  lat: -6.2,
  lng: 106.8,
  radius: 50,
  tagDistance: 1,
  swap: false,
};
test("defaultDisplayName derives clean player name from Google name or email", () => {
  assert.equal(
    defaultDisplayName("Andrian Pratama", "andrian@gmail.com"),
    "Andrian",
  );
  assert.equal(defaultDisplayName(null, "kiran.dev@example.com"), "Kiran");
  assert.equal(defaultDisplayName("VeryLongPlayerName", null), "VeryLongPl");
  assert.equal(defaultDisplayName(null, null), undefined);
});
test("protected API never accepts missing credentials or malformed JSON", async () => {
  const http = request(createApp());
  await http.get("/api/v1/me").expect(401);
  await http.get("/api/v1/rooms/current").expect(401);
  await http
    .post("/api/v1/rooms")
    .set("Content-Type", "application/json")
    .send("{")
    .expect(400);
  if (!process.env.FIREBASE_PROJECT_ID)
    await http
      .post("/api/v1/auth/firebase")
      .set("Authorization", "Bearer invalid")
      .expect(503);
});
test("current restores only the caller's membership without joining or extending the lobby", async () => {
  const rooms = new Rooms();
  const host = { id: "host", name: "Biru", email: null };
  const guest = { id: "guest", name: "Hijau", email: null };
  const app = express();
  app.use((_req, res, next) => {
    res.locals.actor = guest;
    next();
  });
  app.use("/api/v1/rooms", roomRouter(rooms));
  const current = async () =>
    (await request(app).get("/api/v1/rooms/current").expect(200)).body.data;
  const now = Date.now();
  const { code } = await rooms.create(host, settings, now);
  assert.deepEqual(await current(), { code: null });
  await rooms.handle(guest, code, "join", {}, now);
  const ready = await rooms.handle(guest, code, "ready", { ready: true }, now);
  assert.deepEqual(await current(), ready);
  assert.deepEqual(await current(), ready);
  await rooms.handle(guest, code, "leave", {}, now);
  assert.deepEqual(await current(), { code: null });
  await rooms.handle(guest, code, "join", {}, now);
  await rooms.handle(host, code, "kick", { targetId: guest.id }, now);
  assert.deepEqual(await current(), { code: null });
  await rooms.handle(guest, code, "join", {}, now);
  await current();
  await rooms.sweep(now + 30 * 60_000 + 1);
  assert.deepEqual(await current(), { code: null });
});
test(
  "room lifecycle, host permissions, private view, atomic result and stats",
  { skip: !process.env.DATABASE_URL },
  async (t) => {
    const prefix = "test-" + randomUUID();
    const app = createApp(new Rooms(), async (token) => {
      if (!["host", "guest", "stranger"].includes(token))
        throw new AppError("invalid", 401);
      return { uid: prefix + token, email: token + "@example.test" };
    });
    const http = request(app);
    const headers = (token: string) => ({ Authorization: "Bearer " + token });
    const current = async (token: string) =>
      (
        await http
          .get("/api/v1/rooms/current")
          .set(headers(token))
          .expect("Cache-Control", "no-store")
          .expect(200)
      ).body.data;
    const post = (path: string, token = "host", body: object = {}) =>
      http
        .post("/api/v1/" + path)
        .set(headers(token))
        .send(body);
    t.after(async () => {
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
    await http.get("/health").expect(200);
    await post("auth/firebase", "invalid").expect(401);
    const me = (await post("auth/firebase").expect(200)).body.data;
    assert.equal(me.email, "host@example.test");
    await http
      .patch("/api/v1/me")
      .set(headers("host"))
      .send({ name: " " })
      .expect(400);
    await http
      .patch("/api/v1/me")
      .set(headers("host"))
      .send({ name: "Miko" })
      .expect(200);
    await post("rooms", "host", { ...settings, radius: 20 }).expect(400);
    const room = (await post("rooms", "host", settings).expect(201)).body.data;
    assert.equal(room.members[0].name, "Miko");
    assert.match(room.code, /^[A-Z]{4}$/);
    const route = "rooms/" + room.code;
    await http
      .get("/api/v1/" + route)
      .set(headers("stranger"))
      .expect(403);
    const joined = (await post(route + "/join", "guest").expect(200)).body.data;
    assert.equal(joined.members.length, 2);
    assert.equal(joined.members[0].avatar, room.members[0].avatar);
    assert.notEqual(joined.members[0].avatar, joined.members[1].avatar);
    assert.equal(JSON.stringify(joined).includes("example.test"), false);
    await post(route + "/start", "guest").expect(403);
    await post(route + "/start").expect(409);
    await post(route + "/ready", "guest", { ready: true }).expect(200);
    const snapshot = (await post(route + "/start").expect(200)).body.data;
    assert.equal(snapshot.game.phase, "draw");
    assert.ok(!("role" in snapshot.game.players[1]));
    const restored = await current("host");
    assert.equal(restored.roundId, snapshot.roundId);
    assert.equal(restored.game.self.role, snapshot.game.self.role);
    assert.ok(!("role" in restored.game.players[1]));
    assert.deepEqual(await current("stranger"), { code: null });
    await post(route + "/action", "guest", {
      type: "location",
      ...{ lat: 999, lng: 0 },
    }).expect(409);
    await post(route + "/action", "guest", {
      type: "location",
      lat: -6.2,
      lng: 106.8,
    }).expect(200);
    await post(route + "/leave", "guest").expect(200);
    assert.deepEqual(await current("guest"), { code: null });
    assert.deepEqual(await current("host"), { code: null });
    const read = () =>
      http
        .get("/api/v1/" + route)
        .set(headers("host"))
        .expect("Cache-Control", "no-store")
        .expect(200);
    const ended = (await read()).body.data;
    assert.deepEqual(ended.game.result.winners, [me.id]);
    await read();
    assert.equal(
      await db.trResult.count({ where: { roundId: snapshot.roundId } }),
      2,
    );
    const profile = (
      await http.get("/api/v1/me").set(headers("host")).expect(200)
    ).body.data;
    assert.equal(profile.played, 1);
    assert.equal(profile.wins, 1);
    const next = (await post(route + "/rematch").expect(200)).body.data;
    assert.deepEqual(await current("host"), next);
    const again = (await post(route + "/rematch", "guest").expect(200)).body
      .data;
    assert.equal(again.code, next.code);
    assert.notEqual(next.code, room.code);
    assert.equal(again.members[1].avatar, joined.members[1].avatar);
    assert.equal(again.members[1].ready, false);
    assert.equal(again.game, null);
    await post("rooms/" + next.code + "/leave").expect(200);
    const remaining = await http
      .get("/api/v1/rooms/" + next.code)
      .set(headers("guest"))
      .expect(200);
    assert.equal(remaining.body.data.hostId, joined.members[1].id);
  },
);
