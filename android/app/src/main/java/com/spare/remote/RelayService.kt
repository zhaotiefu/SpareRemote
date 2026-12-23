package com.spare.remote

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
    private var worker: HandlerThread? = null
    private var workerHandler: Handler? = null
    @Volatile private var looping = false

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
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "spare:remote").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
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

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        virtualDisplay = projection?.createVirtualDisplay(
            "spare-remote",
            width,
            height,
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
        thread(name = "relay-loop") {
            var token = ""
            var lastHeartbeat = 0L
            var lastFrame = 0L
            var failures = 0
            while (looping) {
                try {
                    if (token.isBlank()) {
                        val identity = DeviceIdentity.load(this@RelayService)
                        val registered = client.register("小米 10", identity.code, identity.deviceKey)
                        token = registered.first
                        SessionState.deviceToken = token
                        SessionState.pairCode = registered.second
                        SessionState.statusText = "等待控制端输入配对码"
                        lastHeartbeat = 0L
                    }
                    val now = System.currentTimeMillis()
                    if (now - lastHeartbeat > 4000) {
                        val apps = RelayClient.launcherApps(packageManager)
                        client.heartbeat(token, SessionState.screenWidth, SessionState.screenHeight, apps)
                        lastHeartbeat = now
                        if (SessionState.statusText.startsWith("连接中断")) {
                            SessionState.statusText = "等待控制端输入配对码"
                        }
                    }
                    if (now - lastFrame > 450) {
                        captureJpeg()?.let { client.uploadFrame(token, it) }
                        lastFrame = now
                    }
                    val commands = client.pullCommands(token)
                    for (index in 0 until commands.length()) {
                        dispatch(commands.getJSONObject(index))
                    }
                    failures = 0
                    Thread.sleep(180)
                } catch (error: Exception) {
                    failures += 1
                    if (failures >= 5) {
                        token = ""
                        failures = 0
                    }
                    SessionState.statusText = "连接中断，正在重试：${error.message ?: "网络错误"}"
                    try {
                        Thread.sleep(1500)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }
    }

    private fun dispatch(command: JSONObject) {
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
            val scaledWidth = 540
            val scaledHeight = (cropped.height * (scaledWidth.toFloat() / cropped.width)).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(cropped, scaledWidth, scaledHeight, true)
            if (scaled !== cropped) cropped.recycle()
            val output = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, 48, output)
            scaled.recycle()
            return output.toByteArray()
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
