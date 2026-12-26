import { z } from "zod";
import { identify, rename, stats, type Account } from "./account.repository.js";
import { AppError } from "../../utils/index.js";
export type Identity = {
  uid: string;
  email: string | null;
  name?: string | null;
};
export type Actor = Account & { email: string | null };
export function defaultDisplayName(
  name?: string | null,
  email?: string | null,
): string | undefined {
  const raw = (name ?? "").trim();
  const fromName = raw
    .split(/\s+/)[0]
    ?.replace(/[\p{Cc}\p{Cf}]/gu, "")
    .slice(0, 10)
    .trim();
  if (fromName) return fromName;
  const local = (email ?? "").split("@")[0]?.trim() ?? "";
  const token = local
    .split(/[._+-]+/)[0]
    ?.replace(/[\p{Cc}\p{Cf}]/gu, "")
    .slice(0, 10)
    .trim();
  if (!token) return undefined;
  return token.charAt(0).toUpperCase() + token.slice(1);
}
export async function account({ uid, email, name }: Identity): Promise<Actor> {
  return {
    ...(await identify(uid, defaultDisplayName(name, email))),
    email,
  };
}
export async function profile(actor: Actor, update?: unknown) {
  const user = { ...actor };
  if (update !== undefined) {
    const parsed = z
      .strictObject({
        name: z
          .string()
          .trim()
          .min(1)
          .max(10)
          .regex(/^[^\p{Cc}\p{Cf}]+$/u),
      })
      .safeParse(update);
    if (!parsed.success) throw new AppError("Nama harus 1–10 karakter.");
    user.name = (await rename(actor.id, parsed.data.name)).name;
  }
  return { ...user, ...(await stats(actor.id)) };
}
