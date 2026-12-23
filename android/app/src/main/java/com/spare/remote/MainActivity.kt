package com.spare.remote

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.net.Uri
import android.provider.Settings
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {
    private lateinit var serverInput: EditText
    private lateinit var statusView: TextView
    private lateinit var codeView: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val refresh = object : Runnable {
        override fun run() {
            renderState()
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("spare", MODE_PRIVATE)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 64, 48, 48)
        }

        root.addView(title("备用机协助"))
        root.addView(body("手机不用插电脑。填入控制页地址，开始远程后，把配对码填到那个网页上，就可以从其他网络点击和打开应用。"))

        root.addView(label("控制页地址"))
        serverInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            hint = "https://你的控制页地址"
            setText(prefs.getString("server", ""))
        }
        root.addView(serverInput)

        val accessButton = Button(this).apply {
            text = "打开本程序的无障碍服务"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }
        root.addView(accessButton)

        val restrictedButton = Button(this).apply {
            text = "打开应用信息，允许受限制的设置"
            setOnClickListener {
                startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(
                        Uri.fromParts("package", packageName, null),
                    ),
                )
            }
        }
        root.addView(restrictedButton)
        root.addView(
            body(
                "侧载安装后，无障碍开关会显示关闭，并提示“出于安全考虑，此设置目前不可用”。先点一次这个开关，再打开应用信息：HyperOS 1 在“高级设置”里打开“允许受限制的设置”，然后回到无障碍，打开“备用机远程点击”。",
            ),
        )

        val startButton = Button(this).apply {
            text = "开始远程协助"
            setOnClickListener { startAssist() }
        }
        root.addView(startButton)

        val stopButton = Button(this).apply {
            text = "停止"
            setOnClickListener {
                startService(Intent(this@MainActivity, RelayService::class.java).setAction(RelayService.ACTION_STOP))
            }
        }
        root.addView(stopButton)

        codeView = title("配对码：—")
        root.addView(codeView)
        statusView = body("尚未开始")
        root.addView(statusView)
        root.addView(body("HyperOS 上请同时允许自启动，并把省电策略设为无限制。通知栏出现“远程协助进行中”时，这台手机正在被操作。"))

        setContentView(ScrollView(this).apply { addView(root) })
    }

    override fun onResume() {
        super.onResume()
        handler.post(refresh)
    }

    override fun onPause() {
        handler.removeCallbacks(refresh)
        super.onPause()
    }

    private fun startAssist() {
        val server = serverInput.text.toString().trim()
        if (!server.startsWith("http://") && !server.startsWith("https://")) {
            statusView.text = "请填写以 http:// 或 https:// 开头的控制页地址"
            return
        }
        getSharedPreferences("spare", MODE_PRIVATE).edit().putString("server", server).apply()
        if (TapAccessibilityService.instance == null) {
            statusView.text = "请先打开本程序自己的无障碍服务，然后再开始。"
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            return
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 21)
            return
        }
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        startActivityForResult(manager.createScreenCaptureIntent(), 42)
    }

    @Deprecated("Uses the platform result callback required by MediaProjection")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 42 || resultCode != Activity.RESULT_OK || data == null) {
            statusView.text = "需要同意屏幕共享，控制端才能看到画面并点击。"
            return
        }
        val server = serverInput.text.toString().trim()
        RelayService.start(this, resultCode, data, server)
    }

    private fun renderState() {
        codeView.text = if (SessionState.pairCode.isBlank()) "配对码：—" else "配对码：${SessionState.pairCode}"
        val access = if (TapAccessibilityService.instance == null) "无障碍未开启" else "无障碍已开启"
        statusView.text = "${SessionState.statusText} · $access"
    }

    private fun title(text: String) = TextView(this).apply {
        this.text = text
        textSize = 22f
        setPadding(0, 24, 0, 12)
    }

    private fun body(text: String) = TextView(this).apply {
        this.text = text
        textSize = 15f
        setPadding(0, 8, 0, 8)
    }

    private fun label(text: String) = TextView(this).apply {
        this.text = text
        textSize = 14f
        setPadding(0, 20, 0, 8)
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        )
    }
}
