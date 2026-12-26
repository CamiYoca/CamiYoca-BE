import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { accountRouter, roomRouter, Rooms } from "./modules/index.js";
import {
  authenticate,
  errorHandler,
  requestLogger,
  type Verifier,
} from "./middleware/index.js";
import { authConfigured, db, verify } from "./config/index.js";
export function createApp(rooms = new Rooms(), verifier: Verifier = verify) {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("etag");
  app.use(
    helmet(),
    cors({ origin: process.env.CORS_ORIGIN || false }),
    requestLogger,
  );
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/health", async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1 FROM "MsUser" LIMIT 1`;
      res.json({
        success: true,
        data: {
          status: "ok",
          authConfigured,
          realtime: "websocket",
          revision: process.env.SOURCE_COMMIT?.slice(0, 12),
        },
      });
    } catch {
      res.status(503).json({ success: false, message: "Database belum siap." });
    }
  });
  app.use(
    "/api/v1",
    rateLimit({
      windowMs: 60000,
      limit: 1800,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, message: "Terlalu banyak permintaan." },
    }),
    express.json({ limit: "8kb" }),
    authenticate(verifier),
    accountRouter,
  );
  app.use("/api/v1/rooms", roomRouter(rooms));
  app.use((_req, res) => {
    res.status(404).json({ success: false, message: "Rute tidak ditemukan." });
  });
  app.use(errorHandler);
  return app;
}
