import { allowRegister, registerDevice } from "@/lib/relay-store";
import { readClientKey, readJsonBody, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  let name = "备用机";
  let code: string | undefined;
  let deviceKey: string | undefined;
  try {
    const body = await readJsonBody(request);
    if (typeof body.name === "string") name = body.name;
    if (typeof body.code === "string") code = body.code;
    if (typeof body.deviceKey === "string") deviceKey = body.deviceKey;
  } catch (error) {
    const message = error instanceof Error && error.message === "请求过大" ? "请求过大" : "登记内容无效";
    return Response.json({ error: message }, { status: 400 });
  }

  const clientKey = readClientKey(request);
  if (!(await allowRegister(clientKey, deviceKey))) {
    return Response.json({ error: "登记次数过多，请稍后再试" }, { status: 429 });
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
    const status = message.includes("配对码") || message.includes("密钥") ? 409 : 503;
    return Response.json({ error: message }, { status });
  }
}
