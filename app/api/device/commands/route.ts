import { connection } from "next/server";
import { getDeviceByToken, takeCommands } from "@/lib/relay-store";
import { readBearer } from "@/lib/same-origin";

export async function GET(request: Request) {
  await connection();
  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });
  return Response.json({ commands: await takeCommands(device) });
}
