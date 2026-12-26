import type { RequestHandler } from "express";
import { account, type Identity } from "../modules/account/index.js";
import { AppError } from "../utils/index.js";
export type Verifier = (token: string) => Promise<Identity>;
export function authenticate(verify: Verifier): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer ([^\s]+)$/i.exec(
      req.get("Authorization") ?? "",
    )?.[1];
    if (!token) throw new AppError("Silakan masuk dahulu.", 401);
    res.locals.actor = await account(await verify(token));
    next();
  };
}
