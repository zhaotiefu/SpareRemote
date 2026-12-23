import { getDeviceByToken, saveFrame } from "@/lib/relay-store";
import { readBearer, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });

  const frameType = (request.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
  if (frameType !== "image/jpeg") {
    return Response.json({ error: "画面格式无效" }, { status: 400 });
  }

  const declared = Number(request.headers.get("content-length") || "");
  if (Number.isFinite(declared) && declared > 450_000) {
    return Response.json({ error: "画面过大或为空" }, { status: 413 });
  }

  const frame = await readFrame(request, 450_000);
  if (!frame || !(await saveFrame(device, frame, "image/jpeg"))) {
    return Response.json({ error: "画面过大或为空" }, { status: 413 });
  }
  return Response.json({ ok: true });
}

async function readFrame(request: Request, limit: number) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, size);
}
