package ai.minch.app.net

import ai.minch.app.nlu.MinchNlu
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import org.json.JSONArray
import org.json.JSONObject

/** Where to send inference. Always the user's own self-hosted node. */
data class MinchServerConfig(
    val baseUrl: String,
    val apiKey: String = "",
    val model: String = "minch-1.0-pro",
) {
    /** Normalises `host:port`, `http://host:8000/v1/` and similar into a root URL. */
    fun serverRoot(): String {
        var root = baseUrl.trim().trimEnd('/')
        if (!root.startsWith("http://") && !root.startsWith("https://")) {
            root = "http://$root"
        }
        if (root.endsWith("/v1")) {
            root = root.dropLast(3).trimEnd('/')
        }
        return root
    }

    fun chatEndpoint(): String = "${serverRoot()}/v1/chat/completions"

    fun modelsEndpoint(): String = "${serverRoot()}/v1/models"
}

data class MinchMessage(val role: String, val content: String) {
    fun toJson(): JSONObject = JSONObject().put("role", role).put("content", content)
}

data class ConnectionInfo(
    val models: List<String>,
    val selectedModelAvailable: Boolean,
    val latencyMs: Long,
)

/**
 * Talks to a self-hosted OpenAI-compatible server (vLLM, llama.cpp or Ollama).
 *
 * No provider SDK and no vendor host names: the only thing this class can reach
 * is the URL the user configured, which is what keeps Minch independent of
 * third-party AI APIs.
 */
class MinchAiService(
    private val config: MinchServerConfig,
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 120_000,
) {

    class UnreachableServerException(message: String, cause: Throwable? = null) : IOException(message, cause)

    /** Probes `/v1/models`; used by the settings screen's "Test connection". */
    suspend fun testConnection(): ConnectionInfo = withIo {
        val started = System.nanoTime()
        val connection = open(config.modelsEndpoint())
        val body = try {
            connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
        val models = parseModelIds(body)
        ConnectionInfo(
            models = models,
            selectedModelAvailable = models.isEmpty() || models.contains(config.model),
            latencyMs = (System.nanoTime() - started) / 1_000_000,
        )
    }

    private fun parseModelIds(body: String): List<String> {
        val ids = mutableListOf<String>()
        try {
            val root = JSONObject(body)
            val data = root.optJSONArray("data") ?: root.optJSONArray("models") ?: JSONArray()
            for (index in 0 until data.length()) {
                val item = data.optJSONObject(index) ?: continue
                val id = item.optString("id").ifBlank { item.optString("name") }
                if (id.isNotBlank()) ids.add(id)
            }
        } catch (error: Exception) {
            throw UnreachableServerException("Server did not return an OpenAI-compatible model list.", error)
        }
        return ids
    }

    /**
     * Streams an answer token by token.
     *
     * [knowledgeContext] is inserted as a system message, so the model is asked
     * to ground its answer in the downloaded packs rather than invent facts.
     * Callers must treat an empty emission as "no answer" and fall back.
     */
    fun streamReply(
        history: List<MinchMessage>,
        language: MinchNlu.Language,
        knowledgeContext: String? = null,
        temperature: Double = 0.6,
    ): Flow<String> = flow {
        val payload = JSONObject().apply {
            put("model", config.model)
            put("stream", true)
            put("temperature", temperature)
            put("messages", JSONArray().apply {
                put(
                    JSONObject()
                        .put("role", "system")
                        .put("content", buildInstruction(language, knowledgeContext)),
                )
                history.forEach { put(it.toJson()) }
            })
        }

        val connection = open(config.chatEndpoint(), method = "POST")
        try {
            connection.outputStream.use { output ->
                output.write(payload.toString().toByteArray(Charsets.UTF_8))
            }
            val reader = BufferedReader(InputStreamReader(connection.inputStream, Charsets.UTF_8))
            reader.use { stream ->
                while (true) {
                    val line = stream.readLine() ?: break
                    if (!line.startsWith("data:")) continue
                    val data = line.removePrefix("data:").trim()
                    if (data.isEmpty()) continue
                    if (data == "[DONE]") break
                    val delta = try {
                        JSONObject(data)
                            .optJSONArray("choices")
                            ?.optJSONObject(0)
                            ?.optJSONObject("delta")
                            ?.optString("content")
                            ?: ""
                    } catch (error: Exception) {
                        // A single malformed frame must not abort a working stream.
                        continue
                    }
                    if (delta.isNotEmpty()) emit(delta)
                }
            }
        } finally {
            connection.disconnect()
        }
    }.flowOn(Dispatchers.IO)

    private fun buildInstruction(language: MinchNlu.Language, knowledgeContext: String?): String {
        val base = "You are Minch AI (ምንጭ AI), an offline-first assistant for Ethiopia and the Horn of Africa. " +
            MinchNlu.languageDirective(language)
        if (knowledgeContext.isNullOrBlank()) return base
        return "$base\n\nGround every factual claim in these passages. If they do not cover the question, say so plainly:\n\n$knowledgeContext"
    }

    private fun open(endpoint: String, method: String = "GET"): HttpURLConnection {
        val uri = URI(endpoint)
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase().orEmpty()
        if (scheme != "https" && !(scheme == "http" && isLocalHost(host))) {
            throw UnreachableServerException("Refusing insecure endpoint: $endpoint")
        }

        val connection = URL(endpoint).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = connectTimeoutMs
        connection.readTimeout = readTimeoutMs
        connection.doInput = true
        if (method == "POST") {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "text/event-stream")
        }
        if (config.apiKey.isNotBlank()) {
            connection.setRequestProperty("Authorization", "Bearer ${config.apiKey}")
        }
        connection.setRequestProperty("User-Agent", "MinchAI-Android/0.1")

        val status = try {
            connection.responseCode
        } catch (error: IOException) {
            connection.disconnect()
            throw UnreachableServerException("Cannot reach ${config.serverRoot()}: ${error.message}", error)
        }
        if (status !in 200..299) {
            val detail = try {
                connection.errorStream?.bufferedReader()?.use { it.readText().take(300) }
            } catch (error: IOException) {
                null
            }
            connection.disconnect()
            throw UnreachableServerException("Server returned HTTP $status${detail?.let { ": $it" } ?: ""}")
        }
        return connection
    }

    private fun isLocalHost(host: String): Boolean {
        if (host == "localhost" || host == "127.0.0.1" || host == "::1") return true
        if (host.startsWith("192.168.") || host.startsWith("10.")) return true
        if (host.startsWith("172.")) {
            val second = host.split('.').getOrNull(1)?.toIntOrNull() ?: return false
            return second in 16..31
        }
        return false
    }

    private suspend fun <T> withIo(block: () -> T): T =
        kotlinx.coroutines.withContext(Dispatchers.IO) { block() }
}
