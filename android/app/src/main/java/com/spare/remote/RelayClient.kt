package com.spare.remote

import android.content.Intent
import android.content.pm.PackageManager
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class RelayClient(private val baseUrl: String) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(12, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val jpegType = "image/jpeg".toMediaType()

    fun register(name: String, code: String, deviceKey: String): Pair<String, String> {
        val body = JSONObject()
            .put("name", name)
            .put("code", code)
            .put("deviceKey", deviceKey)
            .toString()
            .toRequestBody(jsonType)
        val request = Request.Builder()
            .url(endpoint("/api/device/register"))
            .post(body)
            .build()
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw RelayHttpException(response.code, "登记失败 ${response.code}")
            val json = JSONObject(text)
            return json.getString("deviceToken") to json.getString("code")
        }
    }

    fun heartbeat(
        token: String,
        width: Int,
        height: Int,
        apps: List<Pair<String, String>>,
        screenOn: Boolean,
        locked: Boolean,
        lockSecure: Boolean,
    ) {
        val array = JSONArray()
        apps.forEach { (name, packageName) ->
            array.put(JSONObject().put("name", name).put("packageName", packageName))
        }
        val payload = JSONObject()
            .put("name", "小米 10")
            .put("width", width)
            .put("height", height)
            .put("apps", array)
            .put("screenOn", screenOn)
            .put("locked", locked)
            .put("lockSecure", lockSecure)
        val request = Request.Builder()
            .url(endpoint("/api/device/heartbeat"))
            .header("Authorization", "Bearer $token")
            .post(payload.toString().toRequestBody(jsonType))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw RelayHttpException(response.code, "心跳失败 ${response.code}")
        }
    }

    fun uploadFrame(token: String, jpeg: ByteArray) {
        val request = Request.Builder()
            .url(endpoint("/api/device/frame"))
            .header("Authorization", "Bearer $token")
            .post(jpeg.toRequestBody(jpegType))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw RelayHttpException(response.code, "画面上传失败 ${response.code}")
        }
    }

    fun pullCommands(token: String): JSONArray {
        val request = Request.Builder()
            .url(endpoint("/api/device/commands?wait=1"))
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw RelayHttpException(response.code, "取指令失败 ${response.code}")
            return JSONObject(text).optJSONArray("commands") ?: JSONArray()
        }
    }

    private fun endpoint(path: String): String = baseUrl.trimEnd('/') + path

    companion object {
        fun launcherApps(packageManager: PackageManager): List<Pair<String, String>> {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            return packageManager.queryIntentActivities(intent, 0)
                .map { info ->
                    val label = info.loadLabel(packageManager).toString()
                    label to info.activityInfo.packageName
                }
                .distinctBy { it.second }
                .sortedBy { it.first }
        }
    }
}

class RelayHttpException(val status: Int, message: String) : Exception(message)
