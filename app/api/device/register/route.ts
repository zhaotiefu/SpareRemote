import { rejectCrossSiteWrite } from "@/lib/same-origin";
import { registerDevice } from "@/lib/relay-store";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  let name = "备用机";
  try {
    const body = (await request.json()) as { name?: string };
    if (typeof body.name === "string") name = body.name;
  } catch {
    // Phone may register with an empty body.
  }

  const device = registerDevice(name);
  return Response.json({
    deviceId: device.deviceId,
    deviceToken: device.deviceToken,
    code: device.code,
  });
}
