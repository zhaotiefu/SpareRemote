import { joinWithCode, publicStatus } from "@/lib/relay-store";
import { rejectCrossSiteWrite } from "@/lib/same-origin";

export async function POST(request: Request) {
  const blocked = rejectCrossSiteWrite(request);
  if (blocked) return blocked;

  const body = (await request.json()) as { code?: string };
  if (!body.code || typeof body.code !== "string") {
    return Response.json({ error: "请输入配对码" }, { status: 400 });
  }

  const clientKey = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const result = await joinWithCode(body.code, clientKey);
  if ("error" in result) {
    return Response.json({ error: result.error }, { status: result.status });
  }

  return Response.json({
    controllerToken: result.controllerToken,
    status: publicStatus(result.device),
  });
}
