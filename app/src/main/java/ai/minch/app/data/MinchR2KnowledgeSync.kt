package ai.minch.app.data

import android.util.Log
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Streams knowledge packs from the Minch API into SQLite.
 *
 * The manifest is the only endpoint the app needs; the server decides whether
 * that resolves to a CDN URL, a presigned R2 URL or a proxied download, so no
 * R2 credential ever ships in the APK.
 *
 * Memory stays flat: one JSON line is parsed at a time and batches of
 * [MinchSqliteKnowledgeStore.BATCH_SIZE] rows are committed independently.
 * A pack is only marked complete after its SHA-256 matches the manifest, so a
 * dropped connection leaves the old pack intact and the next sync retries.
 */
class MinchR2KnowledgeSync(
    private val store: MinchSqliteKnowledgeStore,
    private val connectTimeoutMs: Int = 15_000,
    private val readTimeoutMs: Int = 60_000,
) {

    data class PackDescriptor(
        val id: String,
        val url: String,
        val title: String,
        val language: String,
        val sha256: String,
        val count: Int,
    )

    data class SyncReport(
        val packsInstalled: Int,
        val entriesInserted: Int,
        val packsSkipped: Int,
        val failures: List<String>,
    ) {
        val isSuccess: Boolean get() = failures.isEmpty()
    }

    sealed class SyncException(message: String) : IOException(message) {
        class InsecureUrl(url: String) :
            SyncException("Refusing plain-HTTP knowledge URL: $url")

        class BadManifest(reason: String) :
            SyncException("Malformed manifest: $reason")
    }

    /**
     * Rejects cleartext for remote hosts. Local development servers are exempt,
     * matching res/xml/network_security_config.xml.
     */
    fun requireAllowedUrl(rawUrl: String) {
        val uri = try {
            URI(rawUrl.trim())
        } catch (error: Exception) {
            throw SyncException.InsecureUrl(rawUrl)
        }
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase() ?: throw SyncException.InsecureUrl(rawUrl)
        when (scheme) {
            "https" -> return
            "http" -> if (!isLocalHost(host)) throw SyncException.InsecureUrl(rawUrl)
            else -> throw SyncException.InsecureUrl(rawUrl)
        }
    }

    private fun isLocalHost(host: String): Boolean {
        if (host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2" || host == "::1") return true
        if (host.startsWith("192.168.") || host.startsWith("10.")) return true
        if (host.startsWith("172.")) {
            val second = host.split('.').getOrNull(1)?.toIntOrNull() ?: return false
            return second in 16..31
        }
        return false
    }

    suspend fun sync(manifestUrl: String, force: Boolean = false): SyncReport =
        withContext(Dispatchers.IO) {
            requireAllowedUrl(manifestUrl)
            val packs = fetchManifest(manifestUrl)
            var installed = 0
            var inserted = 0
            var skipped = 0
            val failures = mutableListOf<String>()

            for (pack in packs) {
                if (!force && store.isPackCurrent(pack.id, pack.sha256)) {
                    skipped += 1
                    continue
                }
                try {
                    val rows = installPack(pack)
                    installed += 1
                    inserted += rows
                } catch (error: Exception) {
                    Log.w(TAG, "pack ${pack.id} failed", error)
                    failures += "${pack.id}: ${error.message ?: error.javaClass.simpleName}"
                }
            }

            SyncReport(installed, inserted, skipped, failures)
        }

    fun fetchManifest(manifestUrl: String): List<PackDescriptor> {
        val body = readAll(openConnection(manifestUrl))
        return parseManifest(body)
    }

    /** Accepts `{ packs: [...] }`, `{ entries: [...] }` or a bare array. */
    fun parseManifest(body: String): List<PackDescriptor> {
        val trimmed = body.trim()
        if (trimmed.isEmpty()) throw SyncException.BadManifest("empty response")

        return when {
            trimmed.startsWith("[") -> parsePackArray(JSONArray(trimmed))
            trimmed.startsWith("{") -> {
                val json = JSONObject(trimmed)
                when {
                    json.has("packs") -> parsePackArray(json.getJSONArray("packs"))
                    json.has("entries") -> listOf(singlePackDescriptor(json))
                    else -> throw SyncException.BadManifest("no packs or entries field")
                }
            }
            else -> throw SyncException.BadManifest("response is neither JSON array nor object")
        }
    }

    private fun parsePackArray(packs: JSONArray): List<PackDescriptor> {
        val descriptors = mutableListOf<PackDescriptor>()
        for (index in 0 until packs.length()) {
            val item = packs.optJSONObject(index) ?: continue
            val url = item.optString("url").ifBlank { item.optString("proxyUrl") }
            if (url.isBlank()) continue
            descriptors.add(
                PackDescriptor(
                    id = item.optString("id").ifBlank { "pack-$index" },
                    url = url,
                    title = item.optString("title").ifBlank { item.optString("id") },
                    language = item.optString("language", "auto"),
                    sha256 = item.optString("sha256").lowercase(),
                    count = item.optInt("count", 0),
                ),
            )
        }
        return descriptors
    }

    private fun singlePackDescriptor(json: JSONObject): PackDescriptor = PackDescriptor(
        id = json.optString("id", "inline"),
        url = json.optString("url"),
        title = json.optString("title", "inline"),
        language = json.optString("language", "auto"),
        sha256 = json.optString("sha256").lowercase(),
        count = json.optInt("count", 0),
    )

    private fun installPack(pack: PackDescriptor): Int {
        requireAllowedUrl(pack.url)
        val digest = MessageDigest.getInstance("SHA-256")

        store.beginPack(
            InstalledPack(
                id = pack.id,
                title = pack.title,
                language = pack.language,
                count = pack.count,
                sha256 = pack.sha256,
                updatedAt = "",
                installedAt = System.currentTimeMillis(),
            ),
        )

        var inserted = 0
        try {
            openConnection(pack.url).use { connection ->
                val gzip = pack.url.substringBefore('?').endsWith(".gz")
                val decoded: InputStream = if (gzip) {
                    GZIPInputStream(BufferedInputStream(connection.inputStream), BUFFER_BYTES)
                } else {
                    BufferedInputStream(connection.inputStream, BUFFER_BYTES)
                }
                val digesting = DigestInputStream(decoded, digest)
                val reader = BufferedReader(InputStreamReader(digesting, Charsets.UTF_8), BUFFER_BYTES)

                val batch = ArrayList<KnowledgeEntry>(MinchSqliteKnowledgeStore.BATCH_SIZE)
                var lineNumber = 0
                reader.use { stream ->
                    while (true) {
                        val line = stream.readLine() ?: break
                        lineNumber += 1
                        val text = line.trim()
                        if (text.isEmpty()) continue
                        val entry = parseEntry(text, pack.id) ?: continue
                        batch.add(entry)
                        if (batch.size >= MinchSqliteKnowledgeStore.BATCH_SIZE) {
                            inserted += store.insertEntries(batch)
                            batch.clear()
                        }
                    }
                }
                inserted += store.insertEntries(batch)
            }
        } catch (error: Exception) {
            store.deletePack(pack.id)
            throw error
        }

        val actualSha = digest.digest().joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
        if (pack.sha256.isNotEmpty() && actualSha != pack.sha256) {
            store.deletePack(pack.id)
            throw SyncException.BadManifest(
                "checksum mismatch for ${pack.id}: expected ${pack.sha256}, got $actualSha",
            )
        }

        store.completePack(pack.id, inserted)
        return inserted
    }

    private fun parseEntry(line: String, packId: String): KnowledgeEntry? {
        val json = try {
            JSONObject(line)
        } catch (error: Exception) {
            Log.w(TAG, "skipping unparsable entry in $packId: ${error.message}")
            return null
        }
        val id = json.optString("id").ifBlank { return null }
        val title = json.optString("title").trim()
        val content = json.optString("content").trim()
        if (title.isEmpty() || content.isEmpty()) return null

        val keywords = when (val raw = json.opt("keywords")) {
            is JSONArray -> (0 until raw.length()).mapNotNull { raw.optString(it).takeIf { k -> k.isNotBlank() } }
            is String -> raw.split(',').map { it.trim() }.filter { it.isNotEmpty() }
            else -> emptyList()
        }

        return KnowledgeEntry(
            id = id,
            packId = packId,
            category = json.optString("category", "general").ifBlank { "general" },
            language = json.optString("language", "auto").lowercase(),
            title = title,
            keywords = keywords,
            content = content,
        )
    }

    private fun openConnection(rawUrl: String): HttpURLConnection {
        requireAllowedUrl(rawUrl)
        val connection = URL(rawUrl.trim()).openConnection() as HttpURLConnection
        connection.requestMethod = "GET"
        connection.connectTimeout = connectTimeoutMs
        connection.readTimeout = readTimeoutMs
        connection.instanceFollowRedirects = true
        connection.setRequestProperty("Accept", "application/json, application/x-ndjson, application/gzip")
        // We decompress ourselves so the SHA-256 covers the JSONL bytes the
        // server hashed, not the transport encoding.
        connection.setRequestProperty("Accept-Encoding", "identity")
        connection.setRequestProperty("User-Agent", USER_AGENT)

        val status = connection.responseCode
        if (status !in 200..299) {
            connection.disconnect()
            throw IOException("HTTP $status from $rawUrl")
        }
        return connection
    }

    private fun readAll(connection: HttpURLConnection): String =
        connection.use { conn ->
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { reader -> reader.readText() }
        }

    private inline fun <T> HttpURLConnection.use(block: (HttpURLConnection) -> T): T =
        try {
            block(this)
        } finally {
            disconnect()
        }

    private companion object {
        const val TAG = "MinchR2Sync"
        const val USER_AGENT = "MinchAI-Android/0.1 (offline-first knowledge sync)"
        const val BUFFER_BYTES = 64 * 1024
    }
}
