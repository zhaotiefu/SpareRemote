package com.spare.remote

import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread

class RelayService : Service() {
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var screenLock: PowerManager.WakeLock? = null
    private var worker: HandlerThread? = null
    private var workerHandler: Handler? = null
    @Volatile private var looping = false
    @Volatile private var deviceToken = ""
    @Volatile private var frameDirty = true
    private var wakeLockRenewedAt = 0L
    private var lastFrameHash = 0
    private var captureWidth = 480
    private var captureHeight = 1040
    private var cachedApps: List<Pair<String, String>> = emptyList()
    private var appsCachedAt = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val data = intent?.projectionData()
        val serverUrl = DeviceIdentity.SERVER_URL
        if (resultCode == 0 || data == null || serverUrl.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        startInForeground()
        acquireWakeLock()
        SessionState.running = true
        SessionState.serverUrl = serverUrl
        SessionState.statusText = "正在连接控制服务"

        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projection = manager.getMediaProjection(resultCode, data)
        projection?.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stopSelf()
            }
        }, Handler(mainLooper))

        startCapture()
        startLoops(serverUrl)
        return START_STICKY
    }

    override fun onDestroy() {
        looping = false
        SessionState.running = false
        SessionState.statusText = "已停止"
        virtualDisplay?.release()
        imageReader?.close()
        projection?.stop()
        wakeLock?.let { if (it.isHeld) it.release() }
        screenLock?.let { if (it.isHeld) it.release() }
        worker?.quitSafely()
        super.onDestroy()
    }

    private fun startInForeground() {
        val channelId = "spare-remote"
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(channelId, "远程协助", NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            1,
            Intent(this, RelayService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle("远程协助进行中")
            .setContentText("这台备用机正在接受你自己的点击操作")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentIntent(open)
            .addAction(0, "停止", stop)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(7, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(7, notification)
        }
    }

    private fun acquireWakeLock() {
        val power = getSystemService(POWER_SERVICE) as PowerManager
        if (wakeLock?.isHeld == true) wakeLock?.release()
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "spare:remote").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
        wakeLockRenewedAt = System.currentTimeMillis()
        keepScreenOn()
    }

    private fun renewWakeLockIfNeeded() {
        if (System.currentTimeMillis() - wakeLockRenewedAt < 30 * 60 * 1000L) return
        val power = getSystemService(POWER_SERVICE) as PowerManager
        if (wakeLock?.isHeld == true) wakeLock?.release()
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "spare:remote").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
        wakeLockRenewedAt = System.currentTimeMillis()
    }

    @Suppress("DEPRECATION")
    private fun keepScreenOn(forceWake: Boolean = false) {
        val power = getSystemService(POWER_SERVICE) as PowerManager
        if (!forceWake && screenLock?.isHeld == true) return
        if (screenLock?.isHeld == true) screenLock?.release()
        screenLock = power.newWakeLock(
            PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
            "spare:screen",
        ).apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
    }

    private fun showWakeNotification() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel("spare-wake", "点亮屏幕", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
        val wake = PendingIntent.getActivity(
            this,
            3,
            Intent(this, WakeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(this, "spare-wake")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("正在点亮屏幕")
            .setContentText("远程协助正在唤醒这台备用机")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setFullScreenIntent(wake, true)
            .setAutoCancel(true)
            .setTimeoutAfter(5000)
            .build()
        manager.notify(8, notification)
    }

    private fun screenOn(): Boolean {
        val power = getSystemService(POWER_SERVICE) as PowerManager
        return power.isInteractive
    }

    private fun keyguard(): KeyguardManager = getSystemService(KEYGUARD_SERVICE) as KeyguardManager

    private fun sleepScreen() {
        screenLock?.let { if (it.isHeld) it.release() }
        screenLock = null
        WakeActivity.close()
        getSystemService(NotificationManager::class.java).cancel(8)

        val service = TapAccessibilityService.instance
        if (service != null) {
            service.sleepScreen()
            if (waitUntilScreenOff()) {
                SessionState.statusText = "已熄灭屏幕"
                frameDirty = true
                return
            }
        }

        if (lockWithDeviceAdmin() && waitUntilScreenOff()) {
            SessionState.statusText = "已熄灭屏幕"
            frameDirty = true
            return
        }

        SessionState.statusText = if (deviceAdminActive()) {
            "熄灭屏幕失败"
        } else {
            "请先在协助程序里允许熄灭屏幕"
        }
        frameDirty = true
    }

    private fun waitUntilScreenOff(): Boolean {
        repeat(8) {
            if (!screenOn()) return true
            try {
                Thread.sleep(150)
            } catch (_: InterruptedException) {
                return !screenOn()
            }
        }
        return !screenOn()
    }

    private fun deviceAdminActive(): Boolean {
        val manager = getSystemService(DEVICE_POLICY_SERVICE) as DevicePolicyManager
        return manager.isAdminActive(ComponentName(this, SleepAdminReceiver::class.java))
    }

    private fun lockWithDeviceAdmin(): Boolean {
        if (!deviceAdminActive()) return false
        val manager = getSystemService(DEVICE_POLICY_SERVICE) as DevicePolicyManager
        return try {
            manager.lockNow()
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun wakeAndUnlock() {
        keepScreenOn(forceWake = true)
        showWakeNotification()
        try {
            val service = TapAccessibilityService.instance
            if (service != null) {
                service.wakeScreen()
            } else {
                startActivity(
                    Intent(this, WakeActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                )
            }
        } catch (error: Exception) {
            SessionState.statusText = "点亮屏幕失败：${error.message ?: "系统拦截"}"
        }
        val guard = keyguard()
        if (!guard.isKeyguardLocked) {
            SessionState.statusText = if (screenOn()) "屏幕已点亮" else "已发送点亮，等待屏幕亮起"
            frameDirty = true
            return
        }
        if (guard.isKeyguardSecure) {
            SessionState.statusText = "手机设了锁屏密码，请先改成无密码或滑动解锁"
            return
        }
        val service = TapAccessibilityService.instance
        if (service == null) {
            SessionState.statusText = "请先打开本程序的无障碍服务"
            return
        }
        val width = SessionState.screenWidth.toFloat()
        val height = SessionState.screenHeight.toFloat()
        service.swipe(width / 2f, height * 0.86f, width / 2f, height * 0.28f, 280)
        SessionState.statusText = "已尝试滑动解锁"
        frameDirty = true
    }

    private fun startCapture() {
        val metrics = DisplayMetrics()
        val windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(metrics)
        val width = metrics.widthPixels
        val height = metrics.heightPixels
        SessionState.screenWidth = width
        SessionState.screenHeight = height

        val thread = HandlerThread("capture").also { it.start() }
        worker = thread
        workerHandler = Handler(thread.looper)

        captureWidth = 480
        captureHeight = (height * (captureWidth.toFloat() / width)).toInt().coerceAtLeast(1)
        imageReader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 3)
        virtualDisplay = projection?.createVirtualDisplay(
            "spare-remote",
            captureWidth,
            captureHeight,
            metrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader?.surface,
            null,
            workerHandler,
        )
    }

    private fun startLoops(serverUrl: String) {
        if (looping) return
        looping = true
        val client = RelayClient(serverUrl)
        thread(name = "relay-commands") { runCommandLoop(client) }
        thread(name = "relay-frames") { runFrameLoop(client) }
        thread(name = "relay-heartbeat") { runHeartbeatLoop(client) }
    }

    private fun runCommandLoop(client: RelayClient) {
        var failures = 0
        while (looping) {
            try {
                val token = ensureToken(client)
                val commands = client.pullCommands(token)
                for (index in 0 until commands.length()) {
                    dispatch(commands.getJSONObject(index))
                    frameDirty = true
                }
                failures = 0
            } catch (error: Exception) {
                failures = noteFailure(failures, error)
            }
        }
    }

    private fun runFrameLoop(client: RelayClient) {
        var failures = 0
        while (looping) {
            try {
                val token = deviceToken
                if (token.isBlank()) {
                    Thread.sleep(80)
                    continue
                }
                val jpeg = captureJpeg()
                if (jpeg == null) {
                    Thread.sleep(40)
                    continue
                }
                client.uploadFrame(token, jpeg)
                failures = 0
            } catch (error: Exception) {
                failures = noteFailure(failures, error, dropToken = false)
            }
        }
    }

    private fun runHeartbeatLoop(client: RelayClient) {
        while (looping) {
            try {
                renewWakeLockIfNeeded()
                val token = deviceToken
                if (token.isNotBlank()) {
                    val now = System.currentTimeMillis()
                    if (cachedApps.isEmpty() || now - appsCachedAt > 30_000) {
                        cachedApps = RelayClient.launcherApps(packageManager)
                        appsCachedAt = now
                    }
                    val guard = keyguard()
                    client.heartbeat(
                        token,
                        SessionState.screenWidth,
                        SessionState.screenHeight,
                        cachedApps,
                        screenOn(),
                        guard.isKeyguardLocked,
                        guard.isKeyguardSecure,
                    )
                    if (SessionState.statusText.startsWith("连接中断")) {
                        SessionState.statusText = "等待控制端输入配对码"
                    }
                }
                Thread.sleep(4000)
            } catch (error: Exception) {
                noteFailure(1, error, dropToken = false)
            }
        }
    }

    @Synchronized
    private fun ensureToken(client: RelayClient): String {
        if (deviceToken.isNotBlank()) return deviceToken
        val identity = DeviceIdentity.load(this)
        val registered = client.register("小米 10", identity.code, identity.deviceKey)
        deviceToken = registered.first
        SessionState.deviceToken = deviceToken
        SessionState.pairCode = registered.second
        SessionState.statusText = "等待控制端输入配对码"
        return deviceToken
    }

    private fun noteFailure(failures: Int, error: Exception, dropToken: Boolean = true): Int {
        val unauthorized = error is RelayHttpException && error.status == 401
        val next = failures + 1
        if (unauthorized || (dropToken && next >= 8)) deviceToken = ""
        SessionState.statusText = "连接中断，正在重试：${error.message ?: "网络错误"}"
        val limited = error is RelayHttpException && (error.status == 429 || error.status == 409)
        val pause = if (limited) 4000L else 800L
        try {
            Thread.sleep(pause)
        } catch (_: InterruptedException) {
            looping = false
        }
        return if (next >= 8) 0 else next
    }

    private fun dispatch(command: JSONObject) {
        val type = command.optString("type")
        if (type == "sleep") {
            sleepScreen()
            return
        }
        if (!screenOn() || keyguard().isKeyguardLocked || type == "wake") {
            wakeAndUnlock()
            if (type == "wake" || keyguard().isKeyguardSecure) return
            try {
                Thread.sleep(500)
            } catch (_: InterruptedException) {
                return
            }
        }
        val service = TapAccessibilityService.instance
        if (service == null) {
            SessionState.statusText = "请先打开本程序的无障碍服务"
            return
        }
        val width = SessionState.screenWidth.toFloat()
        val height = SessionState.screenHeight.toFloat()
        when (command.optString("type")) {
            "tap" -> service.tap(
                (command.optDouble("x") * width).toFloat(),
                (command.optDouble("y") * height).toFloat(),
            )
            "swipe" -> service.swipe(
                (command.optDouble("x1") * width).toFloat(),
                (command.optDouble("y1") * height).toFloat(),
                (command.optDouble("x2") * width).toFloat(),
                (command.optDouble("y2") * height).toFloat(),
                command.optLong("durationMs", 220),
            )
            "key" -> service.press(command.optString("key"))
            "launch" -> service.launch(command.optString("packageName"))
        }
    }

    private fun captureJpeg(): ByteArray? {
        val image = imageReader?.acquireLatestImage() ?: return null
        image.use { current ->
            val plane = current.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val rowPadding = rowStride - pixelStride * current.width
            val bitmap = Bitmap.createBitmap(
                current.width + rowPadding / pixelStride,
                current.height,
                Bitmap.Config.ARGB_8888,
            )
            bitmap.copyPixelsFromBuffer(buffer)
            val cropped = Bitmap.createBitmap(bitmap, 0, 0, current.width, current.height)
            if (cropped !== bitmap) bitmap.recycle()
            val output = ByteArrayOutputStream()
            cropped.compress(Bitmap.CompressFormat.JPEG, 42, output)
            cropped.recycle()
            val jpeg = output.toByteArray()
            val hash = jpeg.contentHashCode()
            if (!frameDirty && hash == lastFrameHash) return null
            lastFrameHash = hash
            frameDirty = false
            return jpeg
        }
    }

    companion object {
        const val ACTION_STOP = "com.spare.remote.STOP"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_DATA = "data"
        const val EXTRA_SERVER = "server"

        fun start(context: Context, resultCode: Int, data: Intent, serverUrl: String) {
            val intent = Intent(context, RelayService::class.java)
                .putExtra(EXTRA_RESULT_CODE, resultCode)
                .putExtra(EXTRA_DATA, data)
                .putExtra(EXTRA_SERVER, serverUrl)
            if (Build.VERSION.SDK_INT >= 26) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }
}

private fun Intent.projectionData(): Intent? {
    return if (Build.VERSION.SDK_INT >= 33) {
        getParcelableExtra(RelayService.EXTRA_DATA, Intent::class.java)
    } else {
        @Suppress("DEPRECATION")
        getParcelableExtra(RelayService.EXTRA_DATA)
    }
}
