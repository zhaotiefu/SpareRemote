import { randomBytes } from "node:crypto";
import { sql, withTransaction } from "@/lib/db";

export type InstalledApp = {
  name: string;
  packageName: string;
};

export type RemoteCommand =
  | { id: string; type: "tap"; x: number; y: number }
  | { id: string; type: "swipe"; x1: number; y1: number; x2: number; y2: number; durationMs: number }
  | { id: string; type: "key"; key: "back" | "home" | "recents" }
  | { id: string; type: "launch"; packageName: string }
  | { id: string; type: "wake" }
  | { id: string; type: "sleep" };

export type DeviceSession = {
  deviceId: string;
  deviceToken: string;
  code: string;
  name: string;
  width: number;
  height: number;
  apps: InstalledApp[];
  lastSeen: number;
  frame: Buffer | null;
  frameType: string;
  frameAt: number;
  hasFrame: boolean;
  commands: RemoteCommand[];
  controllerToken: string | null;
  controllerSeen: number;
  screenOn: boolean;
  locked: boolean;
  lockSecure: boolean;
};

type DeviceRow = {
  device_id: string;
  device_token: string;
  code: string;
  name: string;
  width: number;
  height: number;
  apps: InstalledApp[] | string;
  last_seen: string | number;
  frame?: Buffer | Uint8Array | null;
  frame_type: string;
  frame_at: string | number;
  has_frame?: boolean;
  commands: RemoteCommand[] | string;
  controller_token: string | null;
  controller_seen: string | number;
  screen_on?: boolean;
  locked?: boolean;
  lock_secure?: boolean;
};

const DEVICE_META = `device_id, device_token, code, name, width, height, apps, last_seen,
  frame_type, frame_at, commands, controller_token, controller_seen, (frame is not null) as has_frame,
  screen_on, locked, lock_secure`;

const ONLINE_MS = 90_000;
const JOIN_MS = 10 * 60_000;
const CONTROLLER_IDLE_MS = 30 * 60_000;
const MAX_COMMANDS = 12;
const MAX_FRAME_BYTES = 450_000;
const MAX_ACTIVE_DEVICES = 8;
const REGISTER_WINDOW_MS = 10 * 60_000;
const MAX_REGISTER_ATTEMPTS = 20;

function now() {
  return Date.now();
}

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

function randomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  return Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
}

function asNumber(value: string | number) {
  return typeof value === "number" ? value : Number(value);
}

function asJson<T>(value: T | string): T {
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}

function asFrame(value: Buffer | Uint8Array | null) {
  if (!value) return null;
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

function mapDevice(row: DeviceRow): DeviceSession {
  return {
    deviceId: row.device_id,
    deviceToken: row.device_token,
    code: row.code,
    name: row.name,
    width: row.width,
    height: row.height,
    apps: asJson<InstalledApp[]>(row.apps) ?? [],
    lastSeen: asNumber(row.last_seen),
    frame: asFrame(row.frame ?? null),
    frameType: row.frame_type,
    frameAt: asNumber(row.frame_at),
    hasFrame: row.has_frame ?? Boolean(row.frame),
    commands: asJson<RemoteCommand[]>(row.commands) ?? [],
    controllerToken: row.controller_token,
    controllerSeen: asNumber(row.controller_seen),
    screenOn: row.screen_on ?? true,
    locked: row.locked ?? false,
    lockSecure: row.lock_secure ?? false,
  };
}

async function prune() {
  const cutoff = now() - 10 * 60_000;
  await sql("delete from devices where last_seen < $1", [cutoff]);
  await sql("delete from join_attempts where reset_at < $1", [now()]);
}

export function isOnline(device: DeviceSession) {
  return now() - device.lastSeen < ONLINE_MS;
}

function canJoin(device: DeviceSession) {
  return now() - device.lastSeen < JOIN_MS;
}

function normalizeCode(code: string | undefined) {
  const normalized = code?.trim().toUpperCase() ?? "";
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(normalized) ? normalized : "";
}

function normalizeDeviceKey(deviceKey: string | undefined) {
  const normalized = deviceKey?.trim() ?? "";
  return /^[A-Za-z0-9_-]{16,80}$/.test(normalized) ? normalized : "";
}

export async function registerDevice(name: string, requestedCode?: string, deviceKey?: string) {
  await prune();
  const stableKey = normalizeDeviceKey(deviceKey);
  const stableCode = normalizeCode(requestedCode);

  if (!stableKey) {
    throw new Error("设备密钥无效");
  }

  const existing = await sql<DeviceRow & { device_key: string | null }>(
    "select * from devices where device_key = $1",
    [stableKey],
  );
  if (existing[0]) {
    const device = mapDevice(existing[0]);
    await sql("update devices set last_seen = $2, name = $3 where device_id = $1", [
      device.deviceId,
      now(),
      name.slice(0, 40) || device.name,
    ]);
    device.lastSeen = now();
    return device;
  }

  if (stableCode) {
    const taken = await sql<DeviceRow & { device_key: string | null }>(
      "select * from devices where code = $1",
      [stableCode],
    );
    if (taken[0]) {
      throw new Error("这个配对码已被使用");
    }
  }

  const active = await sql<{ count: string }>(
    "select count(*)::text as count from devices where last_seen > $1",
    [now() - ONLINE_MS],
  );
  if (Number(active[0]?.count ?? 0) >= MAX_ACTIVE_DEVICES) {
    throw new Error("当前连接的手机过多，请稍后再试");
  }

  const device: DeviceSession = {
    deviceId: randomToken(12),
    deviceToken: randomToken(),
    code: stableCode || randomCode(),
    name: name.slice(0, 40) || "备用机",
    width: 1080,
    height: 2340,
    apps: [],
    lastSeen: now(),
    frame: null,
    frameType: "image/jpeg",
    frameAt: 0,
    hasFrame: false,
    commands: [],
    controllerToken: null,
    controllerSeen: 0,
    screenOn: true,
    locked: false,
    lockSecure: false,
  };

  await sql(
    `insert into devices (
      device_id, device_token, code, name, width, height, apps, last_seen, frame_type, frame_at, commands, controller_seen, device_key
    ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12, $13)`,
    [
      device.deviceId,
      device.deviceToken,
      device.code,
      device.name,
      device.width,
      device.height,
      JSON.stringify(device.apps),
      device.lastSeen,
      device.frameType,
      device.frameAt,
      JSON.stringify(device.commands),
      device.controllerSeen,
      stableKey,
    ],
  );
  return device;
}

export async function getDeviceByToken(token: string) {
  const rows = await sql<DeviceRow>(`select ${DEVICE_META} from devices where device_token = $1`, [token]);
  return rows[0] ? mapDevice(rows[0]) : null;
}

function controllerFresh(device: DeviceSession) {
  return Boolean(device.controllerToken) && now() - device.controllerSeen < CONTROLLER_IDLE_MS;
}

async function touchController(device: DeviceSession) {
  if (now() - device.controllerSeen < 30_000) return;
  const seen = now();
  await sql("update devices set controller_seen = $2 where device_id = $1 and controller_token = $3", [
    device.deviceId,
    seen,
    device.controllerToken,
  ]);
  device.controllerSeen = seen;
}

export async function getDeviceByController(token: string) {
  const rows = await sql<DeviceRow>(`select ${DEVICE_META} from devices where controller_token = $1`, [token]);
  const device = rows[0] ? mapDevice(rows[0]) : null;
  if (!device || !controllerFresh(device)) return null;
  await touchController(device);
  return device;
}

export async function getFrameByController(token: string) {
  const device = await getDeviceByController(token);
  if (!device) return null;
  const rows = await sql<{ frame: Buffer | Uint8Array | null; frame_type: string; frame_at: string | number }>(
    "select frame, frame_type, frame_at from devices where controller_token = $1",
    [token],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    frame: asFrame(row.frame),
    frameType: row.frame_type,
    frameAt: asNumber(row.frame_at),
  };
}

export async function touchDevice(
  device: DeviceSession,
  update: {
    width?: number;
    height?: number;
    apps?: InstalledApp[];
    name?: string;
    screenOn?: boolean;
    locked?: boolean;
    lockSecure?: boolean;
  },
) {
  const width = update.width && update.width > 0 ? Math.round(update.width) : device.width;
  const height = update.height && update.height > 0 ? Math.round(update.height) : device.height;
  const name = update.name ? update.name.slice(0, 40) : device.name;
  const apps = update.apps
    ? update.apps
        .filter((app) => app.packageName && app.name)
        .slice(0, 300)
        .map((app) => ({
          name: app.name.slice(0, 40),
          packageName: app.packageName.slice(0, 120),
        }))
    : device.apps;

  const screenOn = update.screenOn ?? device.screenOn;
  const locked = update.locked ?? device.locked;
  const lockSecure = update.lockSecure ?? device.lockSecure;

  await sql(
    `update devices
     set last_seen = $2, width = $3, height = $4, name = $5, apps = $6::jsonb,
         screen_on = $7, locked = $8, lock_secure = $9
     where device_token = $1`,
    [device.deviceToken, now(), width, height, name, JSON.stringify(apps), screenOn, locked, lockSecure],
  );
}

export async function saveFrame(device: DeviceSession, frame: Buffer, frameType: string) {
  if (frame.byteLength === 0 || frame.byteLength > MAX_FRAME_BYTES) {
    return false;
  }
  await sql(
    `update devices
     set frame = $2, frame_type = $3, frame_at = $4, last_seen = $4
     where device_token = $1`,
    [device.deviceToken, frame, frameType, now()],
  );
  return true;
}

export async function takeCommands(device: DeviceSession, touch = true) {
  return withTransaction(async (query) => {
    const rows = await query<{ commands: RemoteCommand[] | string }>(
      "select commands from devices where device_token = $1 for update",
      [device.deviceToken],
    );
    if (!rows[0]) return [];
    const commands = asJson<RemoteCommand[]>(rows[0].commands) ?? [];
    if (commands.length === 0) {
      if (touch) {
        await query("update devices set last_seen = $2 where device_token = $1", [device.deviceToken, now()]);
      }
      return [];
    }
    await query(
      "update devices set commands = '[]'::jsonb, last_seen = $2 where device_token = $1",
      [device.deviceToken, now()],
    );
    return commands;
  });
}

export async function touchLastSeen(deviceToken: string) {
  await sql("update devices set last_seen = $2 where device_token = $1", [deviceToken, now()]);
}

async function readAttempt(clientKey: string) {
  const rows = await sql<{ count: number; reset_at: string | number }>(
    "select count, reset_at from join_attempts where client_key = $1",
    [clientKey],
  );
  return rows[0] ?? null;
}

async function bumpAttempt(clientKey: string, windowMs: number) {
  const ts = now();
  const attempt = await readAttempt(clientKey);
  const resetAt = attempt && asNumber(attempt.reset_at) > ts ? asNumber(attempt.reset_at) : ts + windowMs;
  const count = attempt && asNumber(attempt.reset_at) > ts ? attempt.count + 1 : 1;
  await sql(
    `insert into join_attempts (client_key, count, reset_at)
     values ($1, $2, $3)
     on conflict (client_key) do update set count = excluded.count, reset_at = excluded.reset_at`,
    [clientKey, count, resetAt],
  );
  return count;
}

function attemptBlocked(attempt: { count: number; reset_at: string | number } | null, limit: number) {
  return Boolean(attempt && asNumber(attempt.reset_at) > now() && attempt.count >= limit);
}

export async function allowRegister(clientKey: string, deviceKey?: string) {
  await prune();
  const stableKey = normalizeDeviceKey(deviceKey);
  if (stableKey) {
    const existing = await sql<{ device_id: string }>(
      "select device_id from devices where device_key = $1",
      [stableKey],
    );
    if (existing[0]) {
      const key = `regkey:${stableKey}`;
      if (attemptBlocked(await readAttempt(key), 40)) return false;
      await bumpAttempt(key, REGISTER_WINDOW_MS);
      return true;
    }
  }

  const key = `reg:${clientKey || "anon"}`;
  if (
    attemptBlocked(await readAttempt("reg:new"), 40) ||
    attemptBlocked(await readAttempt(key), MAX_REGISTER_ATTEMPTS)
  ) {
    return false;
  }
  await bumpAttempt("reg:new", REGISTER_WINDOW_MS);
  await bumpAttempt(key, REGISTER_WINDOW_MS);
  return true;
}

export async function joinWithCode(code: string, clientKey: string) {
  await prune();
  const ts = now();
  const normalized = code.trim().toUpperCase();
  const clientBucket = `join:${clientKey}`;
  const codeBucket = `code:${normalized || "invalid"}`;
  const rows = await sql<DeviceRow>(`select ${DEVICE_META} from devices where code = $1`, [normalized]);
  const device = rows[0] ? mapDevice(rows[0]) : null;
  if (device && canJoin(device)) {
    const controllerToken = randomToken();
    await sql(
      "update devices set controller_token = $2, controller_seen = $3 where device_id = $1",
      [device.deviceId, controllerToken, ts],
    );
    await sql("delete from join_attempts where client_key = $1 or client_key = $2", [
      clientBucket,
      codeBucket,
    ]);
    device.controllerToken = controllerToken;
    device.controllerSeen = ts;
    return { device, controllerToken };
  }

  if (
    attemptBlocked(await readAttempt(clientBucket), 12) ||
    attemptBlocked(await readAttempt(codeBucket), 8) ||
    attemptBlocked(await readAttempt("join:failed"), 60)
  ) {
    return { error: "尝试次数过多，请稍后再试", status: 429 as const };
  }

  await bumpAttempt(clientBucket, 10 * 60_000);
  await bumpAttempt(codeBucket, 10 * 60_000);
  await bumpAttempt("join:failed", 10 * 60_000);
  if (device) {
    return { error: "手机暂时没有连上控制服务，请确认备用机上的远程协助仍在运行", status: 404 as const };
  }
  return { error: "配对码无效或手机当前不在线", status: 404 as const };
}

export async function enqueueCommand(device: DeviceSession, command: RemoteCommand) {
  if (!isOnline(device) || !controllerFresh(device)) return false;
  const rows = await sql<{ commands: RemoteCommand[] | string }>(
    "select commands from devices where controller_token = $1",
    [device.controllerToken],
  );
  if (!rows[0]) return false;
  const commands = [...(asJson<RemoteCommand[]>(rows[0].commands) ?? []), command].slice(-MAX_COMMANDS);
  const updated = await sql(
    `update devices
     set commands = $2::jsonb, controller_seen = $3
     where controller_token = $1 and last_seen > $4
     returning device_id`,
    [device.controllerToken, JSON.stringify(commands), now(), now() - ONLINE_MS],
  );
  return updated.length > 0;
}

export function publicStatus(device: DeviceSession) {
  return {
    name: device.name,
    online: isOnline(device),
    width: device.width,
    height: device.height,
    apps: device.apps,
    frameAt: device.frameAt,
    hasFrame: device.hasFrame,
    screenOn: device.screenOn,
    locked: device.locked,
    lockSecure: device.lockSecure,
  };
}

export function newCommandId() {
  return randomToken(8);
}
