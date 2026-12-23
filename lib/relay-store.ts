import { randomBytes } from "node:crypto";

export type InstalledApp = {
  name: string;
  packageName: string;
};

export type RemoteCommand =
  | { id: string; type: "tap"; x: number; y: number }
  | { id: string; type: "swipe"; x1: number; y1: number; x2: number; y2: number; durationMs: number }
  | { id: string; type: "key"; key: "back" | "home" | "recents" }
  | { id: string; type: "launch"; packageName: string };

type DeviceSession = {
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
  commands: RemoteCommand[];
  controllerToken: string | null;
  controllerSeen: number;
};

const ONLINE_MS = 20_000;
const MAX_COMMANDS = 12;
const MAX_FRAME_BYTES = 450_000;

const devicesByToken = new Map<string, DeviceSession>();
const devicesByCode = new Map<string, DeviceSession>();
const devicesByController = new Map<string, DeviceSession>();
const joinAttempts = new Map<string, { count: number; resetAt: number }>();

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

function prune() {
  const cutoff = now() - 10 * 60_000;
  for (const device of devicesByToken.values()) {
    if (device.lastSeen < cutoff) {
      devicesByToken.delete(device.deviceToken);
      devicesByCode.delete(device.code);
      if (device.controllerToken) devicesByController.delete(device.controllerToken);
    }
  }
}

export function isOnline(device: DeviceSession) {
  return now() - device.lastSeen < ONLINE_MS;
}

export function registerDevice(name: string) {
  prune();
  const device: DeviceSession = {
    deviceId: randomToken(12),
    deviceToken: randomToken(),
    code: randomCode(),
    name: name.slice(0, 40) || "备用机",
    width: 1080,
    height: 2340,
    apps: [],
    lastSeen: now(),
    frame: null,
    frameType: "image/jpeg",
    frameAt: 0,
    commands: [],
    controllerToken: null,
    controllerSeen: 0,
  };
  devicesByToken.set(device.deviceToken, device);
  devicesByCode.set(device.code, device);
  return device;
}

export function getDeviceByToken(token: string) {
  return devicesByToken.get(token) ?? null;
}

export function getDeviceByController(token: string) {
  const device = devicesByController.get(token) ?? null;
  if (!device || device.controllerToken !== token) return null;
  return device;
}

export function touchDevice(
  device: DeviceSession,
  update: { width?: number; height?: number; apps?: InstalledApp[]; name?: string },
) {
  device.lastSeen = now();
  if (update.width && update.width > 0) device.width = Math.round(update.width);
  if (update.height && update.height > 0) device.height = Math.round(update.height);
  if (update.name) device.name = update.name.slice(0, 40);
  if (update.apps) {
    device.apps = update.apps
      .filter((app) => app.packageName && app.name)
      .slice(0, 300)
      .map((app) => ({
        name: app.name.slice(0, 40),
        packageName: app.packageName.slice(0, 120),
      }));
  }
}

export function saveFrame(device: DeviceSession, frame: Buffer, frameType: string) {
  if (frame.byteLength === 0 || frame.byteLength > MAX_FRAME_BYTES) {
    return false;
  }
  device.frame = frame;
  device.frameType = frameType;
  device.frameAt = now();
  device.lastSeen = now();
  return true;
}

export function takeCommands(device: DeviceSession) {
  device.lastSeen = now();
  const commands = device.commands;
  device.commands = [];
  return commands;
}

export function joinWithCode(code: string, clientKey: string) {
  prune();
  const attempt = joinAttempts.get(clientKey);
  const ts = now();
  if (attempt && attempt.resetAt > ts && attempt.count >= 12) {
    return { error: "尝试次数过多，请稍后再试", status: 429 as const };
  }
  const normalized = code.trim().toUpperCase();
  const device = devicesByCode.get(normalized);
  if (!device || !isOnline(device)) {
    const next = attempt && attempt.resetAt > ts ? attempt : { count: 0, resetAt: ts + 10 * 60_000 };
    next.count += 1;
    joinAttempts.set(clientKey, next);
    return { error: "配对码无效或手机当前不在线", status: 404 as const };
  }
  if (device.controllerToken) {
    devicesByController.delete(device.controllerToken);
  }
  const controllerToken = randomToken();
  device.controllerToken = controllerToken;
  device.controllerSeen = ts;
  devicesByController.set(controllerToken, device);
  joinAttempts.delete(clientKey);
  return { device, controllerToken };
}

export function enqueueCommand(device: DeviceSession, command: RemoteCommand) {
  if (!isOnline(device)) return false;
  if (device.commands.length >= MAX_COMMANDS) {
    device.commands.shift();
  }
  device.commands.push(command);
  device.controllerSeen = now();
  return true;
}

export function publicStatus(device: DeviceSession) {
  return {
    name: device.name,
    online: isOnline(device),
    width: device.width,
    height: device.height,
    apps: device.apps,
    frameAt: device.frameAt,
    hasFrame: Boolean(device.frame),
  };
}

export function newCommandId() {
  return randomToken(8);
}
