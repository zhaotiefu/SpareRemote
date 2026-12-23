import { getDeviceByToken, touchDevice, type InstalledApp } from "@/lib/relay-store";
import { readBearer, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });

  const body = (await request.json()) as {
    width?: number;
    height?: number;
    name?: string;
    apps?: InstalledApp[];
  };
  await touchDevice(device, body);
  return Response.json({ ok: true, code: device.code });
}
