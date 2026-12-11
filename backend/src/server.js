import "dotenv/config";
import { createApp } from "./app.js";
import { connectDB } from "./db.js";
import { seedDemoData } from "./seed.js";

async function start() {
  const dbInfo = await connectDB();
  await seedDemoData();

  const { httpServer } = createApp();
  const port = Number(process.env.PORT || 5000);

  httpServer.listen(port, "0.0.0.0", () => {
    console.log(
      `[MERN Server] Listening on http://127.0.0.1:${port} (MongoDB mode: ${dbInfo.mode})`
    );
  });
}

start().catch((err) => {
  console.error("[MERN Server] Startup failed:", err);
  process.exit(1);
});
