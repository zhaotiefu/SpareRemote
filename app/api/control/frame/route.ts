import { connection } from "next/server";
import { getDeviceByController } from "@/lib/relay-store";
import { readBearer } from "@/lib/same-origin";

export async function GET(request: Request) {
  await connection();
  const token = readBearer(request);
  const device = token ? await getDeviceByController(token) : null;
  if (!device) return new Response("尚未连接手机", { status: 401 });
  if (!device.frame) return new Response("暂无画面", { status: 404 });
  return new Response(new Uint8Array(device.frame), {
    headers: {
      "content-type": device.frameType,
      "cache-control": "no-store",
    },
  });
}
