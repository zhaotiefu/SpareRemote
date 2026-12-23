import { connection } from "next/server";
import { getDeviceByToken, takeCommands, touchLastSeen } from "@/lib/relay-store";
import { readBearer } from "@/lib/same-origin";

const WAIT_MS = 6000;
const POLL_MS = 70;

export async function GET(request: Request) {
  await connection();
  const token = readBearer(request);
  const device = token ? await getDeviceByToken(token) : null;
  if (!device) return Response.json({ error: "设备未登记" }, { status: 401 });

  const wait = new URL(request.url).searchParams.get("wait") === "1";
  const deadline = Date.now() + (wait ? WAIT_MS : 0);
  let lastTouch = 0;

  while (true) {
    const commands = await takeCommands(device, !wait);
    if (commands.length > 0 || Date.now() >= deadline) {
      if (wait && commands.length === 0) await touchLastSeen(device.deviceToken);
      return Response.json({ commands });
    }
    if (Date.now() - lastTouch > 2000) {
      await touchLastSeen(device.deviceToken);
      lastTouch = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
