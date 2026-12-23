import { getDeviceByToken, touchDevice, type InstalledApp } from "@/lib/relay-store";
import { readBearer, readJsonBody, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request, 96_000);
  } catch (error) {
    const message = error instanceof Error && error.message === "请求过大" ? "请求过大" : "心跳内容无效";
    return Response.json({ error: message }, { status: 400 });
  }
  const apps = Array.isArray(body.apps)
    ? body.apps.filter((app): app is InstalledApp => {
        if (!app || typeof app !== "object") return false;
        const item = app as { name?: unknown; packageName?: unknown };
        return typeof item.name === "string" && typeof item.packageName === "string";
      })
    : undefined;
  await touchDevice(device, {
    width: typeof body.width === "number" ? body.width : undefined,
    height: typeof body.height === "number" ? body.height : undefined,
    name: typeof body.name === "string" ? body.name : undefined,
    apps,
    screenOn: typeof body.screenOn === "boolean" ? body.screenOn : undefined,
    locked: typeof body.locked === "boolean" ? body.locked : undefined,
    lockSecure: typeof body.lockSecure === "boolean" ? body.lockSecure : undefined,
  });
  return Response.json({ ok: true, code: device.code });
}
