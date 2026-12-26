import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { z } from "zod";
import { verify } from "../../config/index.js";
import type { Verifier } from "../../middleware/index.js";
import { AppError } from "../../utils/index.js";
import { account, type Actor } from "../account/index.js";
import type { RoomEvent, Rooms } from "./room.service.js";

type AckResponse =
  { ok: true; data: unknown } | { ok: false; status: number; message: string };
type AckFn = (response: AckResponse) => void;
type AuthedSocket = Socket<
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  Record<string, never>,
  { actor: Actor; roomCode: string | null }
>;

const codeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{4}$/);
const codeOnlySchema = z.strictObject({ code: codeSchema });
const readyPayloadSchema = z.strictObject({
  code: codeSchema,
  ready: z.boolean(),
});
const settingsPayloadSchema = z.strictObject({
  code: codeSchema,
  settings: z.unknown(),
});
const kickPayloadSchema = z.strictObject({
  code: codeSchema,
  targetId: z.string().min(1).max(128),
});
const actionPayloadSchema = z.strictObject({
  code: codeSchema,
  action: z.unknown(),
});

class WindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
  prune(now = Date.now()) {
    const cutoff = now - this.windowMs;
    for (const [key, list] of this.hits) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length) this.hits.set(key, kept);
      else this.hits.delete(key);
    }
  }
}

function extractToken(socket: Socket) {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === "string" && authToken.trim()) {
    return authToken.trim();
  }
  const header = socket.handshake.headers.authorization;
  if (typeof header === "string") {
    return /^Bearer ([^\s]+)$/i.exec(header)?.[1] ?? null;
  }
  return null;
}

function toFailure(err: unknown): AckResponse {
  if (err instanceof AppError) {
    return { ok: false, status: err.statusCode, message: err.message };
  }
  console.error(
    "WebSocket request failed",
    err instanceof Error ? err.constructor.name : typeof err,
  );
  return { ok: false, status: 500, message: "Terjadi kesalahan server." };
}

function respond(ack: unknown, payload: AckResponse) {
  if (typeof ack === "function") (ack as AckFn)(payload);
}

export function attachRealtime(
  httpServer: HttpServer,
  rooms: Rooms,
  verifier: Verifier = verify,
  resolveActor?: (token: string) => Promise<Actor>,
) {
  const io = new Server(httpServer, {
    path: "/socket.io",
    transports: ["websocket"],
    cors: { origin: process.env.CORS_ORIGIN || false },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 10_000,
    pingTimeout: 10_000,
  });

  const roomSockets = new Map<string, Set<AuthedSocket>>();
  const userSockets = new Map<string, Set<AuthedSocket>>();
  const joinLimiter = new WindowLimiter(15, 60_000);
  const actionLimiter = new WindowLimiter(15, 1_000);

  function addToMap(
    map: Map<string, Set<AuthedSocket>>,
    key: string,
    socket: AuthedSocket,
  ) {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(socket);
  }

  function removeFromMap(
    map: Map<string, Set<AuthedSocket>>,
    key: string,
    socket: AuthedSocket,
  ) {
    const set = map.get(key);
    if (!set) return;
    set.delete(socket);
    if (!set.size) map.delete(key);
  }

  function subscribe(socket: AuthedSocket, nextCode: string | null) {
    const normalized = nextCode ? nextCode.toUpperCase() : null;
    if (socket.data.roomCode === normalized) return;
    if (socket.data.roomCode) {
      removeFromMap(roomSockets, socket.data.roomCode, socket);
    }
    socket.data.roomCode = normalized;
    if (normalized) {
      addToMap(roomSockets, normalized, socket);
    }
  }

  async function broadcastRoom(
    code: string,
    now: number,
    originSocketId?: string,
  ) {
    const normalized = code.toUpperCase();
    const subscribers = roomSockets.get(normalized);
    if (!subscribers?.size) return;
    const byUser = new Map<string, AuthedSocket[]>();
    for (const socket of [...subscribers]) {
      if (originSocketId && socket.id === originSocketId) continue;
      const userId = socket.data.actor.id;
      const list = byUser.get(userId);
      if (list) list.push(socket);
      else byUser.set(userId, [socket]);
    }
    for (const [userId, sockets] of byUser) {
      const snapshot = await rooms.snapshotFor(normalized, userId, now);
      if (!snapshot) {
        for (const s of sockets) subscribe(s, null);
        continue;
      }
      for (const s of sockets) {
        if (s.connected && s.data.roomCode === normalized) {
          s.emit("room:state", snapshot);
        }
      }
    }
  }

  function notifyKicked(code: string, targetId: string) {
    const normalized = code.toUpperCase();
    const targets = userSockets.get(targetId);
    if (!targets?.size) return;
    for (const s of [...targets]) {
      if (s.data.roomCode === normalized) {
        subscribe(s, null);
        s.emit("room:kicked", {
          code: normalized,
          message: "Kamu dikeluarkan dari room.",
        });
      }
    }
  }

  function notifyClosed(code: string, reason: "expired", memberIds: string[]) {
    const normalized = code.toUpperCase();
    const subscribers = roomSockets.get(normalized);
    const affected = new Set<AuthedSocket>(subscribers ?? []);
    for (const id of memberIds) {
      for (const s of userSockets.get(id) ?? []) {
        if (s.data.roomCode === normalized) affected.add(s);
      }
    }
    for (const s of affected) {
      subscribe(s, null);
      s.emit("room:closed", {
        code: normalized,
        reason,
        message: "Room ditutup karena tidak aktif.",
      });
    }
  }

  const detachRooms = rooms.onEvent((event: RoomEvent) => {
    if (event.type === "updated") {
      broadcastRoom(event.code, event.now, event.origin).catch(() =>
        console.error("Gagal mengirim pembaruan room."),
      );
    } else if (event.type === "tick") {
      broadcastRoom(event.code, event.now).catch(() =>
        console.error("Gagal mengirim sinkronisasi ronde."),
      );
    } else if (event.type === "kicked") {
      notifyKicked(event.code, event.targetId);
    } else if (event.type === "closed") {
      notifyClosed(event.code, event.reason, event.memberIds);
    }
  });

  const pruneTimer = setInterval(() => {
    joinLimiter.prune();
    actionLimiter.prune();
  }, 60_000);
  pruneTimer.unref();

  io.use(async (socket, next) => {
    try {
      const token = extractToken(socket);
      if (!token) throw new AppError("Silakan masuk dahulu.", 401);
      const actor = resolveActor
        ? await resolveActor(token)
        : await account(await verifier(token));
      socket.data.actor = actor;
      socket.data.roomCode = null;
      next();
    } catch (err) {
      const failure = toFailure(err);
      const error = new Error(
        failure.ok ? "Autentikasi gagal." : failure.message,
      ) as Error & {
        data?: { status: number; message: string };
      };
      if (!failure.ok) {
        error.data = { status: failure.status, message: failure.message };
      }
      next(error);
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AuthedSocket;
    const actor = socket.data.actor;
    addToMap(userSockets, actor.id, socket);

    const handleRpc = (
      event: string,
      fn: (payload: unknown) => Promise<unknown>,
    ) => {
      socket.on(event, async (...args: unknown[]) => {
        const last = args.length ? args[args.length - 1] : undefined;
        const ack = typeof last === "function" ? last : undefined;
        const payload =
          args.length === 0 || (args.length === 1 && ack) ? undefined : args[0];
        try {
          if (!actionLimiter.allow(socket.id)) {
            throw new AppError("Terlalu banyak permintaan.", 429);
          }
          const data = await fn(payload);
          respond(ack, { ok: true, data });
        } catch (err) {
          respond(ack, toFailure(err));
        }
      });
    };

    handleRpc("room:current", async () => {
      const data = await rooms.current(actor);
      if (data.code) subscribe(socket, data.code);
      return data;
    });

    handleRpc("room:create", async (payload) => {
      if (!joinLimiter.allow(actor.id)) {
        throw new AppError("Terlalu banyak percobaan room.", 429);
      }
      const data = await rooms.create(actor, payload);
      subscribe(socket, data.code);
      return data;
    });

    handleRpc("room:join", async (payload) => {
      if (!joinLimiter.allow(actor.id)) {
        throw new AppError("Terlalu banyak percobaan room.", 429);
      }
      const parsed = codeOnlySchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Kode room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "join",
        {},
        Date.now(),
        socket.id,
      );
      if ("code" in data && typeof data.code === "string") {
        subscribe(socket, data.code);
      }
      return data;
    });

    handleRpc("room:get", async (payload) => {
      const parsed = codeOnlySchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Kode room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "get",
        {},
        Date.now(),
        socket.id,
      );
      if ("code" in data && typeof data.code === "string") {
        subscribe(socket, data.code);
      }
      return data;
    });

    handleRpc("room:ready", async (payload) => {
      const parsed = readyPayloadSchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Status siap tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "ready",
        { ready: parsed.data.ready },
        Date.now(),
        socket.id,
      );
      subscribe(socket, parsed.data.code);
      return data;
    });

    handleRpc("room:settings", async (payload) => {
      const parsed = settingsPayloadSchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Pengaturan room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "settings",
        parsed.data.settings,
        Date.now(),
        socket.id,
      );
      subscribe(socket, parsed.data.code);
      return data;
    });

    handleRpc("room:kick", async (payload) => {
      const parsed = kickPayloadSchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Pemain tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "kick",
        { targetId: parsed.data.targetId },
        Date.now(),
        socket.id,
      );
      subscribe(socket, parsed.data.code);
      return data;
    });

    handleRpc("room:start", async (payload) => {
      const parsed = codeOnlySchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Kode room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "start",
        {},
        Date.now(),
        socket.id,
      );
      subscribe(socket, parsed.data.code);
      return data;
    });

    handleRpc("room:action", async (payload) => {
      const parsed = actionPayloadSchema.safeParse(payload);
      if (!parsed.success)
        throw new AppError("Format aksi permainan tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "action",
        parsed.data.action,
        Date.now(),
        socket.id,
      );
      subscribe(socket, parsed.data.code);
      return data;
    });

    handleRpc("room:leave", async (payload) => {
      const parsed = codeOnlySchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Kode room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "leave",
        {},
        Date.now(),
        socket.id,
      );
      subscribe(socket, null);
      return data;
    });

    handleRpc("room:rematch", async (payload) => {
      if (!joinLimiter.allow(actor.id)) {
        throw new AppError("Terlalu banyak percobaan room.", 429);
      }
      const parsed = codeOnlySchema.safeParse(payload);
      if (!parsed.success) throw new AppError("Kode room tidak valid.");
      const data = await rooms.handle(
        actor,
        parsed.data.code,
        "rematch",
        {},
        Date.now(),
        socket.id,
      );
      if ("code" in data && typeof data.code === "string") {
        subscribe(socket, data.code);
      }
      return data;
    });

    socket.on("disconnect", () => {
      subscribe(socket, null);
      removeFromMap(userSockets, actor.id, socket);
    });
  });

  const close = () => {
    clearInterval(pruneTimer);
    detachRooms();
    return new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
  };

  return { io, close };
}
