import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { AppError } from "../utils/index.js";

export const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    connectionTimeoutMillis: 4000,
    idleTimeoutMillis: 15000,
  }),
});
const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
const auth = projectId ? getAuth(initializeApp({ projectId })) : null;
export const authConfigured = !!auth;
export async function verify(token: string) {
  if (!auth) throw new AppError("Firebase belum dikonfigurasi.", 503);
  try {
    const claims = await auth.verifyIdToken(token);
    if (!["google.com", "password"].includes(claims.firebase.sign_in_provider))
      throw new Error();
    return {
      uid: claims.uid,
      email: claims.email ?? null,
      name: typeof claims.name === "string" ? claims.name : null,
    };
  } catch {
    throw new AppError("Sesi tidak valid atau kedaluwarsa.", 401);
  }
}
