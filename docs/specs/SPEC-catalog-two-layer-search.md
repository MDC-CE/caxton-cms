# SPEC-CAT2: two-layer (hierarchical) catalog search — v1.1 (v1.0 frozen; section 9 changes I5 and P3)

Owner: Gabriel. Requested 2026-12-09 ("debería existir el doble embedding jerárquico").
Builds on PR #19 (description index on title + area + stream + description, English only, no placeholders).

## 1. Context and single responsibility

Today the description search has one layer: the phrase is embedded and Qdrant returns the 10 closest description rows (`ce-catalog-descriptions`). A whole description is a long text, so one strong sentence ("Master corporate tax preparation strategies!") is diluted by the rest.

The second layer was started on 2026-10-30 (`searchChunks`, `toChunkDocuments`, `ce-catalog-chunks`) but nothing builds the chunks and nothing calls it.

This change finishes it:

1. **Build chunks.** The nightly sync cuts every description row into short texts. Each text is one chunk:
   - its title, without the campus;
   - its program area and stream;
   - each sentence of its description.
2. **Index chunks.** The sync embeds the chunks into the Qdrant collection `ce-catalog-chunks`.
3. **Second pass.** After the first layer returns its top 10, the same phrase is searched only against the chunks of those 10 destiny codes. The 10 rows are re-ordered by a blended score.

It does NOT:
- search outside the first layer's 10 rows (no new rows appear, none disappear);
- change the first-layer `scores` the playground reads (its 0.42 cut stays valid);
- index Learning pages or landing YAML sections (later, as more chunk sources);
- change the `ce-catalog` keyword database or the FAQ database.

## 2. Input and output contracts

```ts
// shared/playground-catalog.ts
toCatalogChunks(rows: DescriptionDocument[]): CatalogChunkInput[]
// DescriptionDocument = a row from toDescriptionDocuments (lang, kind, destiny_code, title,
// program_area_name, program_stream_name, description)
// CatalogChunkInput (exists) = { lang, destiny_code, kind, subtype, text }
//   subtype: "title" | "topic" | "sentence-<n>" (n from 1)

// server/catalog-second-pass.ts (new)
blendSecondPass(first: FirstLayer, chunkHits: SearchResult[]): SecondPassResult
// FirstLayer = { items: Record<string, unknown>[]; scores: Record<string, number> }  (keyed by slug)
// SecondPassResult = { items; rerank_scores: Record<string, number> }

applySecondPass(query: string, first: FirstLayer, port?: ChunkSearchPort): Promise<SecondPassOutcome>
// ChunkSearchPort = (query, destinyCodes) => Promise<SearchResult[]>   (default: searchChunks)
// SecondPassOutcome = SecondPassResult & { second_pass: boolean }
```

Public response of `GET /api/listings/search` for `database=ce-catalog-descriptions` gains two optional fields:
- `second_pass: boolean`
- `rerank_scores: Record<slug, number>`

`items` keeps the same rows in a new order. `scores` and `count` are unchanged.

## 3. Domain invariants

- I1. The second pass returns exactly the first layer's rows: same set, same count. Only the order may change.
- I2. `scores` (first layer) is never changed.
- I3. Blended score = `(first + best_chunk) / 2`, where `best_chunk` is the highest chunk score of that destiny code. A row with no chunk hit keeps `first` as its blended score.
- I4. Ties keep the first-layer order (stable).
- I5. A chunk is at most `CHUNK_MAX_WORDS` (200) words and at least `CHUNK_MIN_WORDS` (3) words. At most `CHUNK_MAX_SENTENCES` (6) sentences per row. The campus suffix ("(West Campus)", "West Campus") is not part of the title chunk.
- I6. Chunks come only from rows that the description index keeps, so their codes are the codes the first layer can return.
- I7. When the second pass cannot run (collection missing, Qdrant down, empty query or no codes, `CATALOG_SECOND_PASS=0`), the response equals the first layer and `second_pass` is false. It never fails the request.
- I8. A missing `ce-catalog-chunks` collection is not logged as an error on every search, and it does not reset the Qdrant availability cache.

## 4. Ports / external dependencies

- `ChunkSearchPort`: the default is `searchChunks` (Qdrant + local embedding model). Tests use an in-memory fake.
- `indexItems(CATALOG_CHUNKS_DB_NAME, chunks, ["text"])`: the existing indexer. It writes the legacy collection name `ce-catalog-chunks`, the same name `searchChunks` reads.
- No new package, no new service.

## 5. Quality budget (swarm-clean-code v3)

- New functions: under 20 lines, complexity ≤ 6, nesting ≤ 2, ≤ 2 parameters (the port is the optional 3rd parameter of `applySecondPass`; it is a seam, see the PR note), CRAP ≤ 5.
- 100% branch coverage on `toCatalogChunks`, `blendSecondPass`, `applySecondPass` and the sentence splitter.
- No mutation tool is configured in this repo.

## 6. Acceptance criteria

```gherkin
Scenario: C1 a description row becomes title, topic and sentence chunks
  Given an English course "Corporate Income Tax Preparation (West Campus)", area "Business", stream "Accounting",
    and description "Master corporate tax preparation strategies! Transform your accounting expertise."
  When toCatalogChunks runs
  Then the chunks are title "Corporate Income Tax Preparation", topic "Business · Accounting",
    sentence-1 "Master corporate tax preparation strategies!" and sentence-2 "Transform your accounting expertise."

Scenario: C2 short and empty parts are left out
  Given a row with no area and no stream, and a description with a two-word sentence
  Then there is no topic chunk and the two-word sentence is not a chunk

Scenario: C3 at most six sentence chunks per row

Scenario: C4 the nightly sync writes and indexes the chunks
  When writeCatalogSnapshot runs
  Then db/ce-catalog-chunks/items.json holds the chunk documents
  And the sync calls indexItems("ce-catalog-chunks", chunks, ["text"])

Scenario: S1 the second pass re-orders the first layer's 10 rows
  Given first-layer rows A (0.50), B (0.45), C (0.40)
  And chunk hits C 0.90, A 0.40
  Then the order is C (0.65), A (0.45), B (0.45)
  And scores still say A 0.50, B 0.45, C 0.40

Scenario: S2 no row is added or removed
  Given a chunk hit for a code that is not in the first layer
  Then it is ignored

Scenario: S3 the public search reports the second pass
  When /api/listings/search?database=ce-catalog-descriptions&q=tax runs and chunks answer
  Then the response has second_pass true and rerank_scores for every row

Scenario: S4 the second pass is skipped safely
  When the chunk port throws, returns nothing, or CATALOG_SECOND_PASS is "0"
  Then the response is the first layer as before, with second_pass false
```

## 7. Expected error cases

- E1. Chunk collection missing → `searchChunks` returns `[]` without an error log and without resetting availability (I8).
- E2. Port throws → logged once at warn level with the query length only (no text), result = first layer (I7).
- E3. First layer not semantic, or no items → the second pass does not run.
- E4. Rows without `destiny_code` keep their first-layer score.

## 8. Property invariants and QA plan

Properties (vitest, many generated inputs, no new tool):
- P1. For any first layer and any chunk hits, the output is a permutation of the input rows (I1), and `scores` is untouched (I2).
- P2. Every blended score lies between `min(first, best_chunk)` and `max(first, best_chunk)` (I3).
- P3. Every chunk is between 3 and 200 words, and no title chunk ends with "Campus" (I5).

QA (independent, from scratch):
1. Run C1–C4 and S1–S4 with fakes, plus the full repo suite (`vitest run`, one file at a time when SQLite collides locally) and `tsc`.
2. With the real catalog snapshot (playground `/api/v2/destiny/catalog`, read-only), count the chunks and the words per chunk. Report the expected nightly embedding cost.
3. After Edwin merges and reindexes (live): for "tax", "become a nurse", "to code", "learn english", "cooking", "real estate license", "python", "summer camp", compare the order with and without `CATALOG_SECOND_PASS=0`. Each query must keep the same 10 rows.

## 9. v1.1 (2026-12-09, before any code): minimum length only for sentences

One-word titles such as "Python" or "Welding" are the strongest chunks for a one-word search. I5 is changed:
- The 3-word minimum (`CHUNK_MIN_WORDS`) applies to sentence chunks only.
- Title and topic chunks are kept when they have at least one word.
- P3 is changed the same way: sentence chunks have 3 to 200 words; every chunk has 1 to 200 words.
