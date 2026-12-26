import { Router } from "express";
import { show } from "./account.controller.js";
export const accountRouter = Router()
  .post("/auth/firebase", show)
  .get("/me", show)
  .patch("/me", show);
