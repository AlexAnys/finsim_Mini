import { createHash } from "node:crypto";

// The pilot suite writes data, so it may only target an owned loopback environment:
// the CI pilot (scripts/ops/pilot-ci.sh) or a local preview slot (scripts/dev/slot.py).
const owned = [
  { app: "3107", db: "55439", database: "/finsim_pilot", mock: "3189" },
  ...[1, 2].map(n => ({ app: String(3100 + 10 * n), db: String(55400 + 10 * n), database: `/finsim_slot${n}`, mock: String(3180 + 10 * n) })),
];
const loopback = (url: URL) => ["127.0.0.1", "localhost"].includes(url.hostname);

export function pilotTarget() {
  const app = new URL(process.env.PILOT_BASE_URL || "http://127.0.0.1:3107");
  const entry = owned.find(row => row.app === app.port);
  if (!loopback(app) || !entry) throw new Error("Pilot tests only target the CI pilot app (3107) or a local preview slot (3110, 3120)");
  const mock = new URL(process.env.PILOT_MOCK_AI_URL || `http://127.0.0.1:${entry.mock}`);
  if (!loopback(mock) || mock.port !== entry.mock) throw new Error("Pilot mock AI must be the fixture paired with this app");
  return { baseURL: app.origin, mockURL: mock.origin, entry };
}

export function pilotDatabase() {
  const { entry } = pilotTarget();
  const databaseURL = process.env.PILOT_DATABASE_URL;
  if (!databaseURL) throw new Error("PILOT_DATABASE_URL must explicitly target the isolated pilot or slot database");
  const url = new URL(databaseURL);
  if (!loopback(url) || url.port !== entry.db || url.pathname !== entry.database) throw new Error("Refusing to write outside the isolated pilot database");
  const hash = createHash("sha256").update(JSON.stringify({ host: "127.0.0.1", port: url.port, database: url.pathname })).digest("hex");
  return { databaseURL, hash };
}
