"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type InstalledApp = { name: string; packageName: string };

type DeviceStatus = {
  name: string;
  online: boolean;
  width: number;
  height: number;
  apps: InstalledApp[];
  frameAt: number;
  hasFrame: boolean;
  screenOn?: boolean;
  locked?: boolean;
  lockSecure?: boolean;
};

async function api(path: string, token: string | null, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  return response;
}

export function RemoteConsole() {
  const savedCode = useSyncExternalStore(
    () => () => {},
    () => window.localStorage.getItem("spare-remote-code") ?? "",
    () => "",
  );
  const [draftCode, setDraftCode] = useState<string | null>(null);
  const code = draftCode ?? savedCode;
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [query, setQuery] = useState("");
  const [hint, setHint] = useState("连接后，直接点画面即可操作手机。");
  const downloadUrl = useSyncExternalStore(
    () => () => {},
    () => `${window.location.origin}/spare-remote.apk`,
    () => "/spare-remote.apk",
  );
  const imageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const apps = useMemo(() => {
    const list = status?.apps ?? [];
    const keyword = query.trim().toLowerCase();
    if (!keyword) return list;
    return list.filter(
      (app) =>
        app.name.toLowerCase().includes(keyword) || app.packageName.toLowerCase().includes(keyword),
    );
  }, [query, status?.apps]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let frameObjectUrl: string | null = null;
    let statusMisses = 0;

    async function refreshStatus() {
      const response = await api("/api/control/status", token);
      if (!response.ok) {
        statusMisses += 1;
        if (!cancelled && statusMisses >= 4) {
          setError("连接已断开，请重新输入手机上的配对码。");
          setToken(null);
          setStatus(null);
        }
        return;
      }
      statusMisses = 0;
      const next = (await response.json()) as DeviceStatus;
      if (!cancelled) {
        setStatus(next);
        setError(next.online ? null : "手机暂时离线，正在等待它重新连上。");
      }
    }

    async function followFrames() {
      let since = 0;
      while (!cancelled) {
        const response = await api(`/api/control/frame?since=${since}`, token);
        if (cancelled) return;
        if (response.status === 204) {
          await new Promise((resolve) => window.setTimeout(resolve, 80));
          continue;
        }
        if (response.status === 404) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
          continue;
        }
        if (!response.ok) {
          await new Promise((resolve) => window.setTimeout(resolve, 240));
          continue;
        }
        const frameAt = Number(response.headers.get("x-frame-at") || since);
        const blob = await response.blob();
        const nextUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        if (frameObjectUrl) URL.revokeObjectURL(frameObjectUrl);
        frameObjectUrl = nextUrl;
        setFrameUrl(nextUrl);
        if (Number.isFinite(frameAt) && frameAt > 0) since = frameAt;
      }
    }

    void refreshStatus();
    void followFrames();
    const statusTimer = window.setInterval(() => void refreshStatus(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(statusTimer);
      if (frameObjectUrl) URL.revokeObjectURL(frameObjectUrl);
    };
  }, [token]);

  async function join() {
    setJoining(true);
    setError(null);
    try {
      let lastError = "连接失败";
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const response = await fetch("/api/control/join", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const body = (await response.json()) as {
          error?: string;
          controllerToken?: string;
          status?: DeviceStatus;
        };
        if (response.ok && body.controllerToken && body.status) {
          window.localStorage.setItem("spare-remote-code", code.trim().toUpperCase());
          setDraftCode(code.trim().toUpperCase());
          setToken(body.controllerToken);
          setStatus(body.status);
          setHint(
            body.status.online
              ? "已连接。点击画面上的图标即可打开应用。"
              : "已连上这台手机的记录，正在等它重新连上控制服务。",
          );
          return;
        }
        lastError = body.error || "连接失败";
        const phoneMissing = response.status === 404 && lastError.includes("远程协助");
        if (!phoneMissing || attempt === 7) break;
        setError("手机正在重新连接，请稍候…");
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
      }
      setError(lastError);
    } catch {
      setError("连不上控制服务，请确认页面仍在运行。");
    } finally {
      setJoining(false);
    }
  }

  async function send(command: Record<string, unknown>) {
    if (!token) return false;
    const response = await api("/api/control/command", token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error || "操作没有送到手机");
      return false;
    }
    return true;
  }

  async function confirmSleep() {
    if (!(await send({ type: "sleep" }))) return;
    setHint("已发送熄灭屏幕，正在确认…");
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      const response = await api("/api/control/status", token);
      if (!response.ok) continue;
      const next = (await response.json()) as DeviceStatus;
      setStatus(next);
      if (next.screenOn === false) {
        setHint("屏幕已熄灭。");
        return;
      }
    }
    setHint("手机屏幕还亮着。请在备用机打开协助程序，点“允许熄灭屏幕”，启用后再试一次。");
  }

  function pointFromEvent(event: React.PointerEvent<HTMLImageElement>) {
    const image = imageRef.current;
    if (!image) return null;
    const rect = image.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 md:px-6">
      <header className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">备用机远程点击</p>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">远程操作这台备用机</h1>
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          手机不用插电脑。在备用机上打开协助程序并开始远程后，把屏幕上的配对码填到这里，就可以看画面、点按和打开应用。
        </p>
      </header>

      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>下载手机安装包</CardTitle>
          <CardDescription>
            把这个地址发到备用机的浏览器里打开，即可下载 spare-remote.apk。装好后再回到本页输入配对码。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <a
            href="/spare-remote.apk"
            download="spare-remote.apk"
            className={buttonVariants({ className: "w-fit" })}
          >
            下载 spare-remote.apk
          </a>
          <p className="break-all text-sm text-muted-foreground">{downloadUrl}</p>
        </CardContent>
      </Card>

      {!token ? (
        <Card className="max-w-lg">
          <CardHeader>
            <CardTitle>输入配对码</CardTitle>
            <CardDescription>配对码只显示在备用机的协助程序里，8 位，不含容易看错的字符。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="pair-code">配对码</Label>
              <Input
                id="pair-code"
                value={code}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                placeholder="例如 7K2M9QPD"
                onChange={(event) => setDraftCode(event.target.value.toUpperCase())}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void join();
                }}
              />
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button onClick={() => void join()} disabled={joining || code.trim().length < 6}>
              {joining ? "正在连接…" : "连接备用机"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>{status?.name || "备用机"}</CardTitle>
                <div className="flex items-center gap-2">
                  {status?.locked || status?.screenOn === false ? (
                    <Badge variant="secondary">{status.locked ? "已锁屏" : "屏幕已关"}</Badge>
                  ) : null}
                  <Badge variant={status?.online ? "default" : "secondary"}>
                    {status?.online ? "在线" : "离线"}
                  </Badge>
                </div>
              </div>
              <CardDescription>{hint}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    void send({ type: "wake" });
                    setHint(
                      status?.lockSecure
                        ? "已发送点亮。这台手机设了锁屏密码，需要先在手机上改成无密码或滑动解锁。"
                        : "已发送点亮屏幕。",
                    );
                  }}
                >
                  点亮屏幕
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    void confirmSleep();
                  }}
                >
                  熄灭屏幕
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    void send({ type: "key", key: "back" });
                    setHint("已发送返回。");
                  }}
                >
                  返回
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    void send({ type: "key", key: "home" });
                    setHint("已发送主页。");
                  }}
                >
                  主页
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    void send({ type: "key", key: "recents" });
                    setHint("已发送多任务。");
                  }}
                >
                  多任务
                </Button>
              </div>
              <div className="mx-auto w-full max-w-[320px] overflow-hidden rounded-[28px] bg-black p-2 shadow-sm">
                {frameUrl ? (
                  // Frame bytes come from the paired phone, not from a static asset pipeline.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    ref={imageRef}
                    src={frameUrl}
                    alt="备用机当前画面"
                    className="aspect-[9/19.5] w-full touch-none rounded-[22px] object-contain"
                    draggable={false}
                    onPointerDown={(event) => {
                      const point = pointFromEvent(event);
                      if (!point) return;
                      event.currentTarget.setPointerCapture(event.pointerId);
                      dragRef.current = { ...point, moved: false };
                    }}
                    onPointerMove={(event) => {
                      const start = dragRef.current;
                      const point = pointFromEvent(event);
                      if (!start || !point) return;
                      if (Math.hypot(point.x - start.x, point.y - start.y) > 0.02) {
                        start.moved = true;
                      }
                    }}
                    onPointerUp={(event) => {
                      const start = dragRef.current;
                      const point = pointFromEvent(event);
                      dragRef.current = null;
                      if (!start || !point) return;
                      if (start.moved) {
                        void send({
                          type: "swipe",
                          x1: start.x,
                          y1: start.y,
                          x2: point.x,
                          y2: point.y,
                          durationMs: 240,
                        });
                        setHint("已发送滑动。");
                      } else {
                        void send({ type: "tap", x: point.x, y: point.y });
                        setHint("已发送点击。");
                      }
                    }}
                  />
                ) : (
                  <div className="flex aspect-[9/19.5] items-center justify-center rounded-[22px] bg-zinc-900 px-6 text-center text-sm text-zinc-300">
                    {status?.online ? "正在等待手机画面…" : "手机离线，画面会在重新连上后恢复。"}
                  </div>
                )}
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button
                variant="ghost"
                onClick={() => {
                  setToken(null);
                  setStatus(null);
                  setFrameUrl(null);
                  setError(null);
                }}
              >
                断开这台手机
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>打开应用</CardTitle>
              <CardDescription>列表来自备用机上可启动的应用。点名称即可打开，不必在桌面上找图标。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Input
                value={query}
                placeholder="搜索应用名称"
                onChange={(event) => setQuery(event.target.value)}
              />
              {apps.length === 0 ? (
                <p className="rounded-lg bg-muted px-3 py-6 text-center text-sm text-muted-foreground">
                  {status?.online ? "还没有收到应用列表，或没有匹配的应用。" : "手机上线后会显示应用列表。"}
                </p>
              ) : (
                <ul className="grid max-h-[70vh] gap-2 overflow-auto sm:grid-cols-2">
                  {apps.map((app) => (
                    <li key={app.packageName}>
                      <button
                        type="button"
                        className="flex w-full flex-col rounded-lg border border-border px-3 py-2 text-left hover:bg-muted"
                        onClick={() => {
                          void send({ type: "launch", packageName: app.packageName });
                          setHint(`正在打开 ${app.name}`);
                        }}
                      >
                        <span className="font-medium">{app.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{app.packageName}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
