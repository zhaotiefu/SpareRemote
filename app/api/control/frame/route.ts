import { connection } from "next/server";
import { getFrameByController } from "@/lib/relay-store";
import { readBearer } from "@/lib/same-origin";

export async function GET(request: Request) {
  await connection();
  const token = readBearer(request);
  const stored = token ? await getFrameByController(token) : null;
  if (!stored) return new Response("尚未连接手机", { status: 401 });
  if (!stored.frame) return new Response("暂无画面", { status: 404 });

  const since = Number(new URL(request.url).searchParams.get("since") || "0");
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-at": String(stored.frameAt),
  };
  if (Number.isFinite(since) && since > 0 && stored.frameAt <= since) {
    return new Response(null, { status: 204, headers });
  }

  return new Response(new Uint8Array(stored.frame), {
    headers: {
      ...headers,
      "content-type": "image/jpeg",
    },
  });
}
