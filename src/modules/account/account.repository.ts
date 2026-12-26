import { db } from "../../config/index.js";
export type Account = { id: string; name: string };
const select = { id: true, name: true } as const;
export async function identify(uid: string, initialName?: string) {
  const user = await db.msUser.findUnique({ where: { uid }, select });
  return (
    user ??
    db.msUser.upsert({
      where: { uid },
      create: initialName ? { uid, name: initialName } : { uid },
      update: { uid },
      select,
    })
  );
}
export function rename(id: string, name: string) {
  return db.msUser.update({ where: { id }, data: { name }, select });
}
export async function stats(userId: string) {
  const rows = await db.trResult.groupBy({
    by: ["won"],
    where: { userId },
    _count: true,
    _sum: { tags: true },
  });
  return {
    played: rows.reduce((n, r) => n + r._count, 0),
    wins: rows.find((r) => r.won)?._count ?? 0,
    tags: rows.reduce((n, r) => n + (r._sum.tags ?? 0), 0),
  };
}
