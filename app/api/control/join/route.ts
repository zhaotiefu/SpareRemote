import { joinWithCode, publicStatus } from "@/lib/relay-store";
import { newClientKey, readClientKey, readJsonBody, rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  let code = "";
  try {
    const body = await readJsonBody(request);
    code = typeof body.code === "string" ? body.code : "";
  } catch (error) {
    const message = error instanceof Error && error.message === "请求过大" ? "请求过大" : "请输入配对码";
    return Response.json({ error: message }, { status: 400 });
  }
  if (!code) {
    return Response.json({ error: "请输入配对码" }, { status: 400 });
  }

  const existingKey = readClientKey(request);
  const clientKey = existingKey === "anon" ? newClientKey() : existingKey;
  const result = await joinWithCode(code, clientKey);
  const headers = new Headers();
  if (existingKey === "anon") {
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    headers.append(
      "set-cookie",
      `spare_client=${clientKey}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`,
    );
  }
  if ("error" in result) {
    return Response.json({ error: result.error }, { status: result.status, headers });
  }

  return Response.json(
    {
      controllerToken: result.controllerToken,
      status: publicStatus(result.device),
    },
    { headers },
  );
}
