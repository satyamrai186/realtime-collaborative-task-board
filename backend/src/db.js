import mongoose from "mongoose";

let memoryServer = null;

export async function connectDB() {
  const externalUri = process.env.MONGODB_URI?.trim();
  if (externalUri) {
    await mongoose.connect(externalUri);
    return { mode: "atlas/external", uri: externalUri };
  }

  const { MongoMemoryServer } = await import("mongodb-memory-server");
  memoryServer = await MongoMemoryServer.create();
  const memUri = memoryServer.getUri();
  await mongoose.connect(memUri);
  return { mode: "memory", uri: memUri };
}

export async function disconnectDB() {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}
