import {
  enqueueCommand,
  getDeviceByController,
  newCommandId,
  type RemoteCommand,
} from "@/lib/relay-store";
import { readBearer, readJsonBody, rejectCrossSiteWrite } from "@/lib/same-origin";

function clamp01(value: number) {
  if (!Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const token = readBearer(request);
  const device = token ? await getDeviceByController(token) : null;
  if (!device) return Response.json({ error: "尚未连接手机" }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    const message = error instanceof Error && error.message === "请求过大" ? "请求过大" : "操作内容无效";
    return Response.json({ error: message }, { status: 400 });
  }
  const type = body.type;
  let command: RemoteCommand | null = null;

  if (type === "tap") {
    const x = clamp01(Number(body.x));
    const y = clamp01(Number(body.y));
    if (x === null || y === null) {
      return Response.json({ error: "点击坐标无效" }, { status: 400 });
    }
    command = { id: newCommandId(), type: "tap", x, y };
  } else if (type === "swipe") {
    const x1 = clamp01(Number(body.x1));
    const y1 = clamp01(Number(body.y1));
    const x2 = clamp01(Number(body.x2));
    const y2 = clamp01(Number(body.y2));
    if (x1 === null || y1 === null || x2 === null || y2 === null) {
      return Response.json({ error: "滑动坐标无效" }, { status: 400 });
    }
    const durationMs = Math.min(1200, Math.max(80, Number(body.durationMs) || 220));
    command = { id: newCommandId(), type: "swipe", x1, y1, x2, y2, durationMs };
  } else if (type === "key") {
    const key = body.key;
    if (key !== "back" && key !== "home" && key !== "recents") {
      return Response.json({ error: "按键无效" }, { status: 400 });
    }
    command = { id: newCommandId(), type: "key", key };
  } else if (type === "launch") {
    const packageName = typeof body.packageName === "string" ? body.packageName.trim() : "";
    if (!/^[a-zA-Z0-9._]+$/.test(packageName)) {
      return Response.json({ error: "应用包名无效" }, { status: 400 });
    }
    command = { id: newCommandId(), type: "launch", packageName };
  } else if (type === "wake") {
    command = { id: newCommandId(), type: "wake" };
  } else if (type === "sleep") {
    command = { id: newCommandId(), type: "sleep" };
  }

  if (!command) return Response.json({ error: "不支持的操作" }, { status: 400 });
  if (!(await enqueueCommand(device, command))) {
    return Response.json({ error: "手机当前不在线" }, { status: 409 });
  }
  return Response.json({ ok: true, id: command.id });
}
