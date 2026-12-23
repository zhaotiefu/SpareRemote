package com.spare.remote

object SessionState {
    @Volatile var running: Boolean = false
    @Volatile var serverUrl: String = ""
    @Volatile var deviceToken: String = ""
    @Volatile var pairCode: String = ""
    @Volatile var statusText: String = "尚未开始"
    @Volatile var screenWidth: Int = 1080
    @Volatile var screenHeight: Int = 2340
}
