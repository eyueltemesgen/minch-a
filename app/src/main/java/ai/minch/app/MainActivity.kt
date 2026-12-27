package ai.minch.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import ai.minch.app.data.KnowledgeEntry
import ai.minch.app.nlu.MinchNlu
import ai.minch.app.net.MinchAiService
import ai.minch.app.net.MinchMessage
import ai.minch.app.net.MinchServerConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Minimal chat surface: enough to prove the offline-first path end to end.
 *
 * Flow per message: NUL plan → FTS candidates → cross-script ranking →
 * grounded prompt to the self-hosted node → streamed tokens. When the node is
 * unreachable, the top-ranked knowledge passage is shown with its source
 * instead of a hallucinated answer.
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as MinchApplication
        setContent {
            MaterialTheme {
                MinchChatScreen(
                    store = app.knowledgeStore,
                    syncClient = app.syncClient,
                )
            }
        }
    }
}

private data class ChatTurn(val fromUser: Boolean, val text: String, val source: String? = null)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MinchChatScreen(
    store: ai.minch.app.data.MinchSqliteKnowledgeStore,
    syncClient: ai.minch.app.data.MinchR2KnowledgeSync,
) {
    val scope = rememberCoroutineScope()
    var serverUrl by remember { mutableStateOf("http://192.168.1.10:8000") }
    var apiKey by remember { mutableStateOf("") }
    var model by remember { mutableStateOf("minch-1.0-pro") }
    var status by remember { mutableStateOf("Ready") }
    var input by remember { mutableStateOf("") }
    val turns = remember { mutableStateOf(listOf<ChatTurn>()) }
    val listState = rememberLazyListState()

    fun append(turn: ChatTurn) {
        turns.value = turns.value + turn
        scope.launch { listState.animateScrollToItem(turns.value.lastIndex.coerceAtLeast(0)) }
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("ምንጭ AI") }) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = serverUrl,
                onValueChange = { serverUrl = it },
                label = { Text("Self-hosted server") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = model,
                    onValueChange = { model = it },
                    label = { Text("Model") },
                    singleLine = true,
                    modifier = Modifier.weight(2f),
                )
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text("API key") },
                    singleLine = true,
                    modifier = Modifier.weight(3f),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    scope.launch {
                        status = try {
                            val info = MinchAiService(MinchServerConfig(serverUrl, apiKey, model)).testConnection()
                            "Connected · ${info.latencyMs} ms · ${info.models.joinToString().take(80)}"
                        } catch (error: Exception) {
                            "Connection failed: ${error.message}"
                        }
                    }
                }) { Text("Test connection") }

                Button(onClick = {
                    scope.launch {
                        status = try {
                            val report = syncClient.sync(BuildConfig.KNOWLEDGE_MANIFEST_URL)
                            "Synced ${report.packsInstalled} pack(s), ${report.entriesInserted} entries" +
                                if (report.failures.isEmpty()) "" else " · ${report.failures.size} failed"
                        } catch (error: Exception) {
                            "Sync failed: ${error.message}"
                        }
                    }
                }) { Text("Sync packs") }
            }
            Text(text = status, style = MaterialTheme.typography.bodySmall)

            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                items(turns.value) { turn ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(10.dp)) {
                            Text(
                                text = if (turn.fromUser) "You" else "Minch",
                                fontWeight = FontWeight.Bold,
                                style = MaterialTheme.typography.labelMedium,
                            )
                            Text(turn.text)
                            turn.source?.let {
                                Spacer(Modifier.height(4.dp))
                                Text(it, style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    placeholder = { Text("Ask in አማርኛ, Afaan Oromoo, ትግርኛ or English") },
                    modifier = Modifier.weight(1f),
                )
                Button(enabled = input.isNotBlank(), onClick = {
                    val question = input.trim()
                    input = ""
                    append(ChatTurn(true, question))

                    scope.launch {
                        val plan = MinchNlu.planQuery(question)
                        val candidates: List<KnowledgeEntry> = withContext(Dispatchers.IO) {
                            store.searchCandidates(plan.expanded)
                        }
                        val hits = MinchNlu.rank(
                            candidates = candidates,
                            tokens = plan.expanded,
                            title = { it.title },
                            keywords = { it.keywords },
                            category = { it.category },
                            content = { it.content },
                        )

                        val context = hits.joinToString("\n\n") { scored ->
                            val entry = scored.entry
                            "[${entry.title}] (${entry.category})\n${entry.content}"
                        }
                        val history = turns.value
                            .filterNot { it.fromUser && it.text == question }
                            .map { MinchMessage(if (it.fromUser) "user" else "assistant", it.text) }
                            .plus(MinchMessage("user", question))
                            .takeLast(12)

                        val service = MinchAiService(MinchServerConfig(serverUrl, apiKey, model))
                        val partial = StringBuilder()
                        try {
                            val index = turns.value.size
                            turns.value = turns.value + ChatTurn(false, "…")
                            service.streamReply(history, plan.language, context.ifBlank { null })
                                .collect { delta ->
                                    partial.append(delta)
                                    turns.value = turns.value.toMutableList().also { list ->
                                        list[index] = ChatTurn(false, partial.toString())
                                    }
                                }
                            val sourceTag = if (hits.isEmpty()) null else "Grounded in: " + hits.joinToString { it.entry.title }
                            turns.value = turns.value.toMutableList().also { list ->
                                list[index] = ChatTurn(false, partial.toString(), sourceTag)
                            }
                        } catch (error: Exception) {
                            val offline = hits.firstOrNull()?.entry
                            val answer = offline?.let { "${it.title}\n\n${it.content}" }
                                ?: "The Minch server is unreachable and this question is not covered by the downloaded packs."
                            append(
                                ChatTurn(
                                    fromUser = false,
                                    text = answer,
                                    source = offline?.let { "Offline pack: ${it.packId} · ${it.category}" }
                                        ?: "local_knowledge_offline",
                                ),
                            )
                        }
                    }
                }) { Text("Send") }
            }
        }
    }
}
