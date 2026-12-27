package ai.minch.app.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * One knowledge document as stored on the device.
 *
 * `packId` keeps provenance so a pack can be removed without touching others,
 * and so the UI can tell the user where an answer came from.
 */
data class KnowledgeEntry(
    val id: String,
    val packId: String,
    val category: String,
    val language: String,
    val title: String,
    val keywords: List<String>,
    val content: String,
)

data class InstalledPack(
    val id: String,
    val title: String,
    val language: String,
    val count: Int,
    val sha256: String,
    val updatedAt: String,
    val installedAt: Long,
)

/**
 * SQLite + FTS4 store for downloaded R2 knowledge packs.
 *
 * FTS4 (not FTS5) because it ships with every Android API level back to 24.
 * The index is a standalone FTS table kept in sync by triggers: external-content
 * FTS4 tables are cheaper to write but cannot survive `VACUUM` reliably on older
 * SQLite builds, and correctness beats the few saved megabytes here.
 */
class MinchSqliteKnowledgeStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, DB_NAME, null, DB_VERSION) {

    companion object {
        const val DB_NAME = "minch_knowledge.db"
        const val DB_VERSION = 2

        /** Rows per transaction. 250 keeps memory flat while still amortising fsync. */
        const val BATCH_SIZE = 250

        private const val TABLE_PACKS = "r2_packs"
        private const val TABLE_ENTRIES = "r2_entries"
        private const val TABLE_FTS = "r2_entries_fts"

        private const val CREATE_PACKS = """
            CREATE TABLE IF NOT EXISTS $TABLE_PACKS (
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL,
                language TEXT NOT NULL,
                entry_count INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                installed_at INTEGER NOT NULL,
                complete INTEGER NOT NULL DEFAULT 0,
                synced_entries INTEGER NOT NULL DEFAULT 0
            )
        """

        private const val CREATE_ENTRIES = """
            CREATE TABLE IF NOT EXISTS $TABLE_ENTRIES (
                id TEXT PRIMARY KEY NOT NULL,
                pack_id TEXT NOT NULL,
                category TEXT NOT NULL,
                language TEXT NOT NULL,
                title TEXT NOT NULL,
                keywords_text TEXT NOT NULL,
                content TEXT NOT NULL,
                FOREIGN KEY (pack_id) REFERENCES $TABLE_PACKS(id) ON DELETE CASCADE
            )
        """

        private const val CREATE_FTS = """
            CREATE VIRTUAL TABLE IF NOT EXISTS $TABLE_FTS USING fts4(
                title, category, keywords_text, content, tokenize=unicode61
            )
        """

        private const val CREATE_INDEX = """
            CREATE INDEX IF NOT EXISTS idx_entries_pack ON $TABLE_ENTRIES(pack_id)
        """

        private const val CREATE_TRIGGER_INSERT = """
            CREATE TRIGGER IF NOT EXISTS r2_entries_ai AFTER INSERT ON $TABLE_ENTRIES BEGIN
                INSERT INTO $TABLE_FTS(docid, title, category, keywords_text, content)
                VALUES (new.rowid, new.title, new.category, new.keywords_text, new.content);
            END
        """

        private const val CREATE_TRIGGER_DELETE = """
            CREATE TRIGGER IF NOT EXISTS r2_entries_ad AFTER DELETE ON $TABLE_ENTRIES BEGIN
                DELETE FROM $TABLE_FTS WHERE docid = old.rowid;
            END
        """

        /** FTS4 MATCH treats these as operators; quoting each token defuses them. */
        internal fun quoteToken(token: String): String = "\"" + token.replace("\"", "\"\"") + "\""

        internal fun matchExpression(tokens: List<String>): String? {
            val usable = tokens.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            if (usable.isEmpty()) return null
            return usable.joinToString(" OR ") { quoteToken(it) }
        }
    }

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(CREATE_PACKS)
        db.execSQL(CREATE_ENTRIES)
        db.execSQL(CREATE_FTS)
        db.execSQL(CREATE_INDEX)
        db.execSQL(CREATE_TRIGGER_INSERT)
        db.execSQL(CREATE_TRIGGER_DELETE)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Knowledge packs are re-downloadable, so a rebuild is cheaper and safer
        // than a migration that could leave the FTS index out of sync.
        db.execSQL("DROP TRIGGER IF EXISTS r2_entries_ai")
        db.execSQL("DROP TRIGGER IF EXISTS r2_entries_ad")
        db.execSQL("DROP TABLE IF EXISTS $TABLE_FTS")
        db.execSQL("DROP TABLE IF EXISTS $TABLE_ENTRIES")
        db.execSQL("DROP TABLE IF EXISTS $TABLE_PACKS")
        onCreate(db)
    }

    /** True when this exact pack revision is already installed. */
    fun isPackCurrent(packId: String, sha256: String): Boolean {
        readableDatabase.query(
            TABLE_PACKS,
            arrayOf("sha256", "complete"),
            "id = ?",
            arrayOf(packId),
            null,
            null,
            null,
        ).use { cursor ->
            return cursor.moveToFirst() && cursor.getString(0) == sha256 && cursor.getInt(1) == 1
        }
    }

    /**
     * Starts a pack install: clears any previous rows for it and records the
     * pack as incomplete. Batches are then written with [insertEntries] and the
     * pack only becomes visible to search after [completePack].
     *
     * Splitting the write into short transactions matters: a 200k-row pack can
     * take a minute to stream, and holding one transaction open that long would
     * block every concurrent read on the main thread.
     */
    fun beginPack(pack: InstalledPack) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete(TABLE_PACKS, "id = ?", arrayOf(pack.id))
            db.insertOrThrow(
                TABLE_PACKS,
                null,
                ContentValues().apply {
                    put("id", pack.id)
                    put("title", pack.title)
                    put("language", pack.language)
                    put("entry_count", pack.count)
                    put("sha256", pack.sha256)
                    put("updated_at", pack.updatedAt)
                    put("installed_at", pack.installedAt)
                    put("complete", 0)
                    put("synced_entries", 0)
                },
            )
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** Writes one batch inside its own transaction. Returns rows inserted. */
    fun insertEntries(entries: List<KnowledgeEntry>): Int {
        if (entries.isEmpty()) return 0
        val db = writableDatabase
        db.beginTransaction()
        try {
            var inserted = 0
            for (entry in entries) {
                val rowId = db.insertWithOnConflict(
                    TABLE_ENTRIES,
                    null,
                    entry.toValues(),
                    SQLiteDatabase.CONFLICT_REPLACE,
                )
                if (rowId >= 0L) inserted += 1
            }
            db.setTransactionSuccessful()
            return inserted
        } finally {
            db.endTransaction()
        }
    }

    /** Marks a pack searchable. `syncedEntries` is what actually landed. */
    fun completePack(packId: String, syncedEntries: Int) {
        writableDatabase.execSQL(
            "UPDATE $TABLE_PACKS SET complete = 1, synced_entries = ? WHERE id = ?",
            arrayOf<Any>(syncedEntries, packId),
        )
    }

    fun deletePack(packId: String) {
        writableDatabase.delete(TABLE_PACKS, "id = ?", arrayOf(packId))
    }

    fun installedPacks(): List<InstalledPack> {
        val packs = mutableListOf<InstalledPack>()
        readableDatabase.query(
            TABLE_PACKS,
            null,
            null,
            null,
            null,
            null,
            "installed_at DESC",
        ).use { cursor ->
            while (cursor.moveToNext()) {
                packs.add(
                    InstalledPack(
                        id = cursor.getString(cursor.getColumnIndexOrThrow("id")),
                        title = cursor.getString(cursor.getColumnIndexOrThrow("title")),
                        language = cursor.getString(cursor.getColumnIndexOrThrow("language")),
                        count = cursor.getInt(cursor.getColumnIndexOrThrow("entry_count")),
                        sha256 = cursor.getString(cursor.getColumnIndexOrThrow("sha256")),
                        updatedAt = cursor.getString(cursor.getColumnIndexOrThrow("updated_at")),
                        installedAt = cursor.getLong(cursor.getColumnIndexOrThrow("installed_at")),
                    ),
                )
            }
        }
        return packs
    }

    fun entryCount(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM $TABLE_ENTRIES", null).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getInt(0) else 0
        }
    }

    /**
     * FTS lookup for already-expanded tokens. Ranking is left to [ai.minch.app.nlu.MinchNlu]
     * because FTS4 has no bm25(); ordering here is deterministic only.
     */
    fun searchCandidates(tokens: List<String>, limit: Int = 24): List<KnowledgeEntry> {
        val match = matchExpression(tokens) ?: return emptyList()
        val sql = """
            SELECT e.id, e.pack_id, e.category, e.language, e.title, e.keywords_text, e.content
            FROM $TABLE_FTS f
            JOIN $TABLE_ENTRIES e ON e.rowid = f.docid
            JOIN $TABLE_PACKS p ON p.id = e.pack_id
            WHERE $TABLE_FTS MATCH ? AND p.complete = 1
            LIMIT ?
        """
        return readableDatabase.rawQuery(sql, arrayOf(match, limit.toString())).use { cursor ->
            cursor.toEntries()
        }
    }

    /** Visual search: ML Kit labels are matched against titles, keywords and categories. */
    fun searchByVisualLabels(labels: List<String>, limit: Int = 12): List<KnowledgeEntry> {
        val tokens = labels.flatMap { label -> label.split(' ', '-', '_') }
        return searchCandidates(tokens, limit)
    }

    private fun Cursor.toEntries(): List<KnowledgeEntry> {
        val entries = mutableListOf<KnowledgeEntry>()
        while (moveToNext()) {
            entries.add(
                KnowledgeEntry(
                    id = getString(0),
                    packId = getString(1),
                    category = getString(2),
                    language = getString(3),
                    title = getString(4),
                    keywords = getString(5).split(' ').filter { it.isNotBlank() },
                    content = getString(6),
                ),
            )
        }
        return entries
    }

    private fun KnowledgeEntry.toValues(): ContentValues = ContentValues().apply {
        put("id", id)
        put("pack_id", packId)
        put("category", category)
        put("language", language)
        put("title", title)
        put("keywords_text", keywords.joinToString(" "))
        put("content", content)
    }
}
