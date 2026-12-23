package com.spare.remote

import android.content.Context
import java.security.SecureRandom

data class DeviceIdentity(val code: String, val deviceKey: String) {
    companion object {
        const val SERVER_URL = "https://spare-remote.apps.grok.bot"
        private const val ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

        fun load(context: Context): DeviceIdentity {
            val prefs = context.getSharedPreferences("spare", Context.MODE_PRIVATE)
            var code = prefs.getString("pairCode", "").orEmpty()
            var deviceKey = prefs.getString("deviceKey", "").orEmpty()
            if (code.length != 8 || deviceKey.length < 16) {
                code = randomCode()
                deviceKey = randomKey()
                prefs.edit().putString("pairCode", code).putString("deviceKey", deviceKey).apply()
            }
            SessionState.pairCode = code
            return DeviceIdentity(code, deviceKey)
        }

        private fun randomCode(): String {
            val random = SecureRandom()
            return CharArray(8) { ALPHABET[random.nextInt(ALPHABET.length)] }.concatToString()
        }

        private fun randomKey(): String {
            val bytes = ByteArray(24)
            SecureRandom().nextBytes(bytes)
            return bytes.joinToString("") { "%02x".format(it) }
        }
    }
}
