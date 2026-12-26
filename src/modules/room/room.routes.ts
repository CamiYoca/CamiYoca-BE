import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { roomController } from "./room.controller.js";
import type { Rooms } from "./room.service.js";
export function roomRouter(rooms: Rooms) {
  const limit = rateLimit({
    windowMs: 60000,
    limit: 15,
    keyGenerator: (_req, res) => res.locals.actor.id,
    message: { success: false, message: "Terlalu banyak percobaan room." },
  });
  const router = Router();
  router.post("/", limit, roomController(rooms, "create"));
  router.get("/current", roomController(rooms, "current"));
  router.get("/:code", roomController(rooms, "get"));
  router.post("/:code/join", limit, roomController(rooms, "join"));
  router.post("/:code/rematch", limit, roomController(rooms, "rematch"));
  for (const op of ["ready", "settings", "kick", "start", "action", "leave"])
    router.post("/:code/" + op, roomController(rooms, op));
  return router;
}
