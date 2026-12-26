import type { RequestHandler } from "express";
import type { Rooms } from "./room.service.js";
export function roomController(rooms: Rooms, op: string): RequestHandler {
  return async (req, res) => {
    const actor = res.locals.actor;
    const data = await (op === "create"
      ? rooms.create(actor, req.body)
      : rooms.handle(actor, String(req.params.code), op, req.body));
    res.status(op === "create" ? 201 : 200).json({ success: true, data });
  };
}
