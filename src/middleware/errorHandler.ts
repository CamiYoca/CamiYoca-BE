import type { ErrorRequestHandler } from "express";
import { AppError } from "../utils/index.js";
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ success: false, message: err.message });
    return;
  }
  const status = [400, 413, 415].includes(err.status) ? err.status : 500;
  if (status === 500) console.error("Request failed", err?.constructor?.name);
  res
    .status(status)
    .json({
      success: false,
      message:
        status === 500
          ? "Terjadi kesalahan server."
          : "Periksa ukuran dan format JSON.",
    });
};
