import { db } from "../../config/index.js";
import { winners, type Game } from "../../game/index.js";
export async function recordRound(id: string, g: Game) {
  const won = winners(g);
  if (!won || !g.result) return;
  await db.trRound.upsert({
    where: { id },
    update: {},
    create: {
      id,
      mode: g.settings.mode,
      startedAt: new Date(g.startsAt),
      endedAt: new Date(g.result.at),
      results: {
        create: g.players.map((p) => ({
          userId: p.id,
          tags: p.tags,
          won: won.includes(p.id),
        })),
      },
    },
  });
}
