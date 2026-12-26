import { z } from "zod";
import { identify, rename, stats, type Account } from "./account.repository.js";
import { AppError } from "../../utils/index.js";
export type Identity = { uid: string; email: string | null };
export type Actor = Account & { email: string | null };
export async function account({ uid, email }: Identity): Promise<Actor> {
  return { ...(await identify(uid)), email };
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
