import { rejectCrossSiteWrite } from "@/lib/same-origin";
import { registerDevice } from "@/lib/relay-store";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  let name = "备用机";
  let code: string | undefined;
  let deviceKey: string | undefined;
  try {
    const body = (await request.json()) as { name?: string; code?: string; deviceKey?: string };
    if (typeof body.name === "string") name = body.name;
    if (typeof body.code === "string") code = body.code;
    if (typeof body.deviceKey === "string") deviceKey = body.deviceKey;
  } catch {
    // Phone may register with an empty body.
  }

  try {
    const device = await registerDevice(name, code, deviceKey);
    return Response.json({
      deviceId: device.deviceId,
      deviceToken: device.deviceToken,
      code: device.code,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "登记失败";
    const status = message.includes("配对码") ? 409 : 503;
    return Response.json({ error: message }, { status });
  }
}
