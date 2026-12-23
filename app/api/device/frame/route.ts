import { getDeviceByToken, saveFrame } from "@/lib/relay-store";
import { readBearer, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });

  const frameType = request.headers.get("content-type") || "image/jpeg";
  if (!frameType.startsWith("image/")) {
    return Response.json({ error: "画面格式无效" }, { status: 400 });
  }

  const buffer = Buffer.from(await request.arrayBuffer());
  if (!(await saveFrame(device, buffer, frameType))) {
    return Response.json({ error: "画面过大或为空" }, { status: 413 });
  }
  return Response.json({ ok: true });
}
