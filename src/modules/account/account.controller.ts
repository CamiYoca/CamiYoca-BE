import type { RequestHandler } from "express";
import { profile } from "./account.service.js";
export const show: RequestHandler = async (req, res) => {
  res.json({
    success: true,
    data: await profile(
      res.locals.actor,
      req.method === "PATCH" ? (req.body ?? {}) : undefined,
    ),
  });
};
