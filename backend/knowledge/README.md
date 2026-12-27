# Knowledge shards

Each `*.jsonl` file here becomes one R2 pack when you call
`POST /api/r2/packs {"action":"publish_builtin"}` (or one pack per upload).

One JSON object per line:

```json
{"id":"stable-unique-id","category":"history","language":"am","title":"…","keywords":["…"],"content":"…"}
```

- `id` must be unique across all shards; duplicates are dropped on publish.
- `language` is one of `am`, `om`, `ti`, `en`, `auto`.
- `keywords` may be a JSON array or a comma-separated string.
- Bodies are expected to be short passages (a paragraph or two). Retrieval
  returns 3–4 of them per question and the model is told to answer only from
  them, so long documents dilute grounding.

## `ethiopia-seed.jsonl`

A **draft** sample: 14 entries covering the capital, Aksum, Lalibela, the coffee
ceremony, the Abay and the Simien Mountains. It exists so the publish → sync →
retrieve pipeline can be exercised end to end.

It is not vetted content:

- The Amharic and English entries were written from widely published facts.
- The Afaan Oromoo and Tigrinya entries cover only the capital and **need native
  speaker review** — in particular the Afaan Oromoo rendering of "African Union"
  (`Gumii Afriikaa`) and the Tigrinya `ርእሰ ከተማ`.
- Nothing here is curriculum or legal text. Do not ship it as an authority on
  either.

Replace it with reviewed shards before the app is distributed.
