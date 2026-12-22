import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { decryptSecret, encryptSecret } from "./google.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const storePath = process.env.DATA_FILE || join(root, "data", "store.json");
const formatMarker = "AGENTIC_TODO_STORE_V1\n";
const directory = dirname(storePath);
let store;
let writes = Promise.resolve();

export async function loadStore() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  try {
    const contents = await readFile(storePath, "utf8");
    if (!contents.startsWith(formatMarker)) {
      throw new Error("Data store is not encrypted or has an unsupported format.");
    }
    store = JSON.parse(decryptSecret(contents.slice(formatMarker.length)));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    store = { users: {}, sessions: {}, states: {}, actions: {}, deviceAuth: {}, runs: {} };
    await saveStore();
  }
  for (const key of ["users", "sessions", "states", "actions", "deviceAuth", "runs"]) {
    if (store[key] === undefined) store[key] = {};
    if (!store[key] || typeof store[key] !== "object" || Array.isArray(store[key])) {
      throw new Error(`Invalid data store: expected ${key} object.`);
    }
  }
  for (const auth of Object.values(store.deviceAuth)) auth.polling = false;
  return store;
}

export function getStore() {
  if (!store) throw new Error("Data store has not been loaded.");
  return store;
}

export function saveStore() {
  if (!store) throw new Error("Data store has not been loaded.");
  const pendingWrite = writes.catch(() => {}).then(async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const temporaryPath = `${storePath}.${randomUUID()}.tmp`;
    const encrypted = `${formatMarker}${encryptSecret(JSON.stringify(store))}`;
    await writeFile(temporaryPath, encrypted, { mode: 0o600 });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, storePath);
  });
  writes = pendingWrite;
  return pendingWrite;
}
