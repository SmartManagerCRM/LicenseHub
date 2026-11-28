package me.smartmanager.license.android

import me.smartmanager.license.HttpResult
import me.smartmanager.license.HttpTransport
import java.net.HttpURLConnection
import java.net.URL

/** Dependency-free HTTPS transport. Run SDK calls off the main thread. Refuses non-HTTPS URLs. */
class UrlConnectionTransport(private val timeoutMs: Int = 15_000) : HttpTransport {
    override fun post(url: String, jsonBody: String, headers: Map<String, String>) = exec("POST", url, jsonBody, headers)
    override fun get(url: String, headers: Map<String, String>) = exec("GET", url, null, headers)

    private fun exec(method: String, url: String, body: String?, headers: Map<String, String>): HttpResult {
        require(url.startsWith("https://")) { "License API must use HTTPS" }
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method; c.connectTimeout = timeoutMs; c.readTimeout = timeoutMs
            c.setRequestProperty("Accept", "application/json"); headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
            if (body != null) { c.doOutput = true; c.setRequestProperty("Content-Type", "application/json"); c.outputStream.use { it.write(body.toByteArray()) } }
            val status = c.responseCode
            val text = (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            return HttpResult(status, text)
        } finally { c.disconnect() }
    }
}
