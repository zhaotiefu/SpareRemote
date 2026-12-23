import { connection } from "next/server";
import { getDeviceByController, publicStatus } from "@/lib/relay-store";
import { readBearer } from "@/lib/same-origin";

export async function GET(request: Request) {
  await connection();
  const token = readBearer(request);
  const device = token ? await getDeviceByController(token) : null;
  if (!device) return Response.json({ error: "尚未连接手机" }, { status: 401 });
  return Response.json(publicStatus(device));
}
