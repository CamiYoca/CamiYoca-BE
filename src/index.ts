import { createServer } from "node:http";
import { createApp } from "./app.js";
import { attachRealtime, Rooms } from "./modules/index.js";
import { db } from "./config/index.js";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL wajib diisi.");
const rooms = new Rooms();
const server = createServer(createApp(rooms));
const realtime = attachRealtime(server, rooms);
server.listen(Number(process.env.PORT ?? 3000), "0.0.0.0");
const interval = setInterval(() => {
  rooms.sweep().catch(() => console.error("Gagal menyimpan hasil ronde."));
}, 1000);
function shutdown() {
  clearInterval(interval);
  realtime
    .close()
    .catch(() => {})
    .finally(() => {
      server.close(async () => {
        try {
          await rooms.sweep();
        } finally {
          await db.$disconnect();
        }
      });
    });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
