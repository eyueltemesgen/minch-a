package ai.minch.app.nlu

/**
 * Deterministic query understanding: normalisation, cross-script expansion,
 * stemming and bounded fuzzy matching.
 *
 * Everything here is pure Kotlin with no Android or network dependencies, which
 * is what makes "works with the radio off" testable on the JVM.
 */
object MinchNlu {

    enum class Language(val code: String, val label: String) {
        AMHARIC("am", "አማርኛ"),
        AFAAN_OROMOO("om", "Afaan Oromoo"),
        TIGRINYA("ti", "ትግርኛ"),
        ENGLISH("en", "English"),
        MIXED("mixed", "Mixed");

        companion object {
            fun fromCode(code: String?): Language =
                entries.firstOrNull { it.code.equals(code, ignoreCase = true) } ?: ENGLISH
        }
    }

    data class QueryPlan(
        val original: String,
        val normalized: String,
        val language: Language,
        val tokens: List<String>,
        val expanded: List<String>,
        val isFollowUp: Boolean,
        val isVisualRequest: Boolean,
    )

    data class ScoredEntry<T>(val entry: T, val score: Double)

    private val ETHIOPIC = Regex("[\\u1200-\\u139F\\u2D80-\\u2DDF\\uAB00-\\uAB2F]")
    private val LATIN = Regex("[A-Za-z]")
    private val NON_WORD = Regex("[^\\p{L}\\p{N}]+")

    private val TIGRINYA_MARKERS = setOf("እዩ", "እያ", "ኣብ", "ናይ", "ከም", "ዝኾነ", "እንታይ")
    private val OROMO_MARKERS = setOf(
        "maal", "maali", "akkam", "jecha", "keessa", "barnoota", "mana", "barumsaa",
        "nuti", "isin", "kana", "sana", "hundaa", "tokko",
    )

    private val SHORTHAND = mapOf(
        "g12" to listOf("grade", "12"),
        "g11" to listOf("grade", "11"),
        "g10" to listOf("grade", "10"),
        "g9" to listOf("grade", "9"),
        "eqn" to listOf("equation"),
        "eq" to listOf("equation"),
        "smry" to listOf("summary"),
        "hw" to listOf("homework"),
        "ch" to listOf("chapter"),
        "ex" to listOf("exercise"),
        "qs" to listOf("question"),
        "q" to listOf("question"),
        "sol" to listOf("solution"),
        "tmrw" to listOf("tomorrow"),
        "pls" to listOf("please"),
        "tnx" to listOf("thanks"),
        "thx" to listOf("thanks"),
    )

    /**
     * Terms that mean the same thing across the four working languages.
     * Deliberately small and hand-checked: a wrong synonym pair silently changes
     * retrieval behaviour, so this grows only with review.
     */
    private val SYNONYMS: Map<String, List<String>> = mapOf(
        "capital" to listOf("ዋና", "ከተማ", "magaalaa"),
        "coffee" to listOf("ቡና", "buna", "bunaa"),
        "water" to listOf("ውሃ", "ዉሃ", "bishaan", "ማይ"),
        "school" to listOf("ትምህርት", "ቤት", "mana", "barumsaa", "ትምህርቲ"),
        "river" to listOf("ወንዝ", "laga"),
        "history" to listOf("ታሪክ", "seenaa", "ታሪኽ"),
        "grade" to listOf("ክፍል", "kutaa", "ደረጃ"),
        "exam" to listOf("ፈተና", "qormaata", "ፈተነ"),
        "teacher" to listOf("አስተማሪ", "barsiisaa", "መምህር"),
        "book" to listOf("መጽሐፍ", "kitaaba", "መጽሓፍ"),
        "law" to listOf("ሕግ", "ህግ", "seera"),
        "king" to listOf("ንጉስ", "mootii"),
        "bridge" to listOf("ድልድይ", "ritee", "ድልድል"),
        "mountain" to listOf("ተራራ", "gaara", "እምባ"),
        "market" to listOf("ገበያ", "gabaa", "ገበያ"),
    )

    private val LATIN_SUFFIXES = listOf("ingly", "edly", "ing", "ed", "es", "ly", "s")
    private val GEEZ_PREFIXES = listOf("የ", "በ", "ለ", "ከ", "ወ", "ኣ", "እ")

    private val FOLLOW_UP_MARKERS = setOf(
        "it", "that", "this", "those", "these", "they", "them", "he", "she",
        "እሱ", "እሷ", "እነሱ", "ይህ", "ያ", "እዚህ", "isaa", "ishee", "kana", "sana",
    )

    private val VISUAL_MARKERS = setOf(
        "photo", "picture", "image", "scan", "camera", "barcode", "label",
        "ፎቶ", "ምስል", "ስካን", "ስእሊ", "suuraa", "fuula",
    )

    fun detectLanguage(text: String): Language {
        val geez = ETHIOPIC.findAll(text).count()
        val latin = LATIN.findAll(text).count()
        if (geez == 0 && latin == 0) return Language.ENGLISH
        if (geez == 0) {
            val words = normalize(text).split(' ')
            return if (words.count { OROMO_MARKERS.contains(it) } > 0) Language.AFAAN_OROMOO else Language.ENGLISH
        }
        if (latin > geez) return Language.MIXED

        val words = normalize(text).split(' ')
        return if (words.count { TIGRINYA_MARKERS.contains(it) } > 0) Language.TIGRINYA else Language.AMHARIC
    }

    /** NFC, lowercase, punctuation to spaces, collapsed whitespace. */
    fun normalize(text: String): String =
        text.normalize(java.text.Normalizer.Form.NFC)
            .lowercase()
            .replace(NON_WORD, " ")
            .trim()
            .replace(Regex("\\s+"), " ")

    fun tokenize(text: String): List<String> {
        val normalized = normalize(text)
        if (normalized.isEmpty()) return emptyList()
        return normalized.split(' ').filter { it.length >= 2 || it.all { ch -> ch.isDigit() } }
    }

    fun expandShorthand(tokens: List<String>): List<String> {
        val expanded = mutableListOf<String>()
        for (token in tokens) {
            val replacement = SHORTHAND[token]
            if (replacement != null) {
                expanded.addAll(replacement)
            } else {
                expanded.add(token)
            }
        }
        return expanded.distinct()
    }

    fun expandSynonyms(tokens: List<String>): List<String> {
        val expanded = mutableListOf<String>()
        for (token in tokens) {
            expanded.add(token)
            SYNONYMS[token]?.let { expanded.addAll(it) }
            // Reverse direction: a query in Amharic should also reach the
            // English/Afaan Oromoo wording of the same knowledge entry.
            for ((head, aliases) in SYNONYMS) {
                if (aliases.any { alias -> alias == token }) {
                    expanded.add(head)
                    expanded.addAll(aliases)
                }
            }
        }
        return expanded.distinct()
    }

    /**
     * Very light stemming. Latin words lose a single inflectional suffix;
     * Ge'ez words lose a leading prepositional prefix. Over-stemming is worse
     * than under-stemming here, so the guards are deliberately conservative.
     */
    fun stem(token: String): String {
        if (token.length < 4) return token
        if (ETHIOPIC.containsMatchIn(token)) {
            for (prefix in GEEZ_PREFIXES) {
                if (token.startsWith(prefix) && token.length - prefix.length >= 3) {
                    return token.removePrefix(prefix)
                }
            }
            return token
        }
        val suffix = LATIN_SUFFIXES.firstOrNull { candidate ->
            token.endsWith(candidate) && token.length - candidate.length >= 3
        }
        return if (suffix != null) token.dropLast(suffix.length) else token
    }

    /**
     * Damerau-Levenshtein distance bounded by [maxDistance]. Returns
     * `maxDistance + 1` as soon as the bound is provably exceeded, so a typo
     * check stays linear instead of quadratic across a large vocabulary.
     */
    fun distance(a: String, b: String, maxDistance: Int = 1): Int {
        if (a == b) return 0
        if (kotlin.math.abs(a.length - b.length) > maxDistance) return maxDistance + 1
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length

        var previousPrevious = IntArray(b.length + 1)
        var previous = IntArray(b.length + 1) { it }
        var current = IntArray(b.length + 1)

        for (i in 1..a.length) {
            current[0] = i
            var rowMinimum = current[0]
            for (j in 1..b.length) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                var value = minOf(
                    previous[j] + 1,
                    current[j - 1] + 1,
                    previous[j - 1] + cost,
                )
                if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) {
                    value = minOf(value, previousPrevious[j - 2] + 1)
                }
                current[j] = value
                if (value < rowMinimum) rowMinimum = value
            }
            if (rowMinimum > maxDistance) return maxDistance + 1
            val recycled = previousPrevious
            previousPrevious = previous
            previous = current
            current = recycled
        }
        return if (previous[b.length] > maxDistance) maxDistance + 1 else previous[b.length]
    }

    fun isFollowUp(text: String): Boolean {
        val tokens = tokenize(text)
        if (tokens.isEmpty()) return false
        if (tokens.size > 6) return false
        return tokens.any { FOLLOW_UP_MARKERS.contains(it) }
    }

    fun isVisualRequest(text: String): Boolean {
        val tokens = tokenize(text)
        return tokens.any { VISUAL_MARKERS.contains(it) } || text.contains("📷")
    }

    /**
     * Builds the token set used for retrieval. Follow-ups inherit the previous
     * question's content tokens so "and its population?" still finds the entry
     * about the city discussed one turn earlier.
     */
    fun planQuery(text: String, previousUserText: String? = null, requestedLanguage: String? = null): QueryPlan {
        val detected = requestedLanguage
            ?.takeIf { it.equals("am") || it.equals("om") || it.equals("ti") || it.equals("en") }
            ?.let { Language.fromCode(it) }
            ?: detectLanguage(text)

        val tokens = tokenize(text)
        val followUp = isFollowUp(text) && !previousUserText.isNullOrBlank()
        val carryOver = if (followUp) topicTokens(previousUserText!!) else emptyList()

        val expanded = expandSynonyms(expandShorthand(tokens + carryOver))
            .flatMap { token -> listOf(token, stem(token)) }
            .distinct()

        return QueryPlan(
            original = text,
            normalized = normalize(text),
            language = detected,
            tokens = tokens,
            expanded = expanded,
            isFollowUp = followUp,
            isVisualRequest = isVisualRequest(text),
        )
    }

    private fun topicTokens(text: String): List<String> =
        tokenize(text).filter { !FOLLOW_UP_MARKERS.contains(it) && it.length > 2 }

    /**
     * Cross-script ranking used when the SQLite MATCH already filtered the
     * candidates. Mirrors the server-side weights so on-device and API answers
     * cite the same passage.
     */
    fun <T> rank(
        candidates: List<T>,
        tokens: List<String>,
        title: (T) -> String,
        keywords: (T) -> List<String>,
        category: (T) -> String,
        content: (T) -> String,
        limit: Int = 4,
        minimumScore: Double = 2.0,
    ): List<ScoredEntry<T>> {
        if (tokens.isEmpty()) return emptyList()
        val scored = candidates.mapNotNull { candidate ->
            val titleTokens = tokenize(title(candidate)).toSet()
            val keywordTokens = keywords(candidate).flatMap { tokenize(it) }.toSet()
            val categoryTokens = tokenize(category(candidate)).toSet()
            val contentTokens = tokenize(content(candidate)).toSet()
            var score = 0.0
            for (token in tokens) {
                if (titleTokens.contains(token)) score += 3.0
                if (keywordTokens.contains(token)) score += 2.5
                if (categoryTokens.contains(token)) score += 1.5
                if (contentTokens.contains(token)) score += 1.0
            }
            if (score >= minimumScore) ScoredEntry(candidate, score) else null
        }
        return scored.sortedWith(compareByDescending<ScoredEntry<T>> { it.score }).take(limit)
    }

    /** Instruction fragment that pins the response to one language. */
    fun languageDirective(language: Language): String = when (language) {
        Language.AMHARIC ->
            "Reply only in Amharic using Ethiopic script. Do not answer in English even if the source text is English."
        Language.TIGRINYA ->
            "Reply only in Tigrinya using Ethiopic script. Do not answer in Amharic or English."
        Language.AFAAN_OROMOO ->
            "Reply only in Afaan Oromoo using Qubee (Latin) script. Do not answer in English."
        Language.ENGLISH ->
            "Reply only in English. Quote Ethiopian-language source terms in their original script when needed."
        Language.MIXED ->
            "The user mixed languages: answer in the dominant language of the question and keep technical terms recognisable."
    }

    /**
     * Detects an obvious language violation, e.g. an English-only answer to an
     * Amharic question. Used to regenerate once before the answer is shown.
     */
    fun violatesLanguage(response: String, expected: Language): Boolean {
        val detected = detectLanguage(response)
        return when (expected) {
            Language.AMHARIC, Language.TIGRINYA -> detected != Language.AMHARIC &&
                detected != Language.TIGRINYA && detected != Language.MIXED
            Language.AFAAN_OROMOO -> detected != Language.AFAAN_OROMOO && detected != Language.MIXED
            else -> false
        }
    }
}
