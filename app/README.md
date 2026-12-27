# Minch AI — Android client

Offline-first Jetpack Compose client: inference runs on your own server, knowledge
lives on the device, and nothing is sent to a third-party AI vendor.

## Status

| Area | File | State |
| --- | --- | --- |
| Pack download + verify | `data/MinchR2KnowledgeSync.kt` | Implemented |
| SQLite + FTS4 store | `data/MinchSqliteKnowledgeStore.kt` | Implemented |
| Query understanding | `nlu/MinchNlu.kt` | Implemented |
| Self-hosted chat stream | `net/MinchAiService.kt` | Implemented |
| Chat screen + settings | `MainActivity.kt` | Minimal, functional |
| Camera / OCR / visual search | — | Not implemented (ML Kit deps declared) |
| Math, chemistry, curriculum, Ethiopian solvers | — | Not implemented |
| Bundled model/vision asset gating | — | Not implemented |
| Chat, library, nav, theming screens | — | Not implemented |

**Not compiled yet.** The build box used for this work has no JDK or Android SDK
(`java: command not found`, `ANDROID_HOME` unset), so these sources are reviewed
but unverified by a compiler. Run `./gradlew assembleDebug` on a machine with
Android Studio before trusting the build.

## Build

```bash
cd app
./gradlew assembleDebug          # needs JDK 17 + Android SDK 35
./gradlew testDebugUnitTest      # MinchNlu is pure Kotlin and JVM-testable
```

There is no Gradle wrapper committed yet: run `gradle wrapper` once, or open the
folder in Android Studio, which generates it.

## How offline-first works

1. `MinchR2KnowledgeSync.sync(manifestUrl)` fetches the pack manifest from
   `BuildConfig.KNOWLEDGE_MANIFEST_URL` (`/api/r2/packs`).
2. Each pack is streamed as JSONL, one line at a time. Lines are inserted in
   batches of 250, each in its own transaction, so memory stays flat and a large
   pack never holds a write lock for the whole download.
3. A `DigestInputStream` hashes the *decompressed* bytes while streaming. The
   pack becomes searchable (`complete = 1`) only after the SHA-256 matches the
   manifest; otherwise its rows are deleted and the previous revision stays.
4. Queries go through `MinchNlu.planQuery` (NFC normalisation, shorthand
   expansion, cross-script synonyms, light stemming, follow-up carry-over), then
   FTS4 `MATCH`, then `MinchNlu.rank` with the same weights the server uses.
5. The answer is streamed from the user's own server with the retrieved passages
   injected as a system message. If the server is unreachable, the top passage is
   shown with its pack id and category — extractive, never invented.

## Security notes

- No R2 credential ships in the APK. Only the public manifest URL is compiled in;
  the server decides between CDN, presigned and proxied download URLs.
- `requireAllowedUrl` rejects plain HTTP for remote hosts; cleartext is allowed
  only for localhost, `10.0.2.2` and RFC1918 LAN addresses, matching
  `res/xml/network_security_config.xml`.
