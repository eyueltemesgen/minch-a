package ai.minch.app

import android.app.Application
import ai.minch.app.data.MinchR2KnowledgeSync
import ai.minch.app.data.MinchSqliteKnowledgeStore

/**
 * Process-wide singletons. The SQLite helper is cheap to construct but opening
 * it per screen would multiply the FTS index handles for no benefit.
 */
class MinchApplication : Application() {
    val knowledgeStore: MinchSqliteKnowledgeStore by lazy { MinchSqliteKnowledgeStore(this) }
    val syncClient: MinchR2KnowledgeSync by lazy { MinchR2KnowledgeSync(knowledgeStore) }
}
