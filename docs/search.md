# Search by meaning

Ri searches tasks, notes and Stream captures two ways at once: keywords
(SQLite FTS5, BM25) and meaning (vectors in sqlite-vec). This page is how the
meaning half works. People's version: `guide/guides/search.md`.

## Decisions (2026-12-08)

- **A model on the computer, by default, with nothing to set up.** Before
  this, vectors came from OpenAI's `text-embedding-3-small` with an
  `OPENAI_API_KEY`, and without one search quietly became keyword-only. No
  subscription harness offers embeddings, so a key was the only way, and
  almost nobody had one set (the owner's own production Home stopped indexing
  when it moved off the source checkout's `.env.local`). Small open models now
  match that model for this job, so the default is one that runs locally:
  free, private, and working for everyone on first start.
- **EmbeddingGemma 300M, 4-bit ONNX, on onnxruntime-node.** Measured on an
  M-series Mac Mini against 400 of the owner's real tasks: about 100 ms a
  record, 6 to 8 ms a query once loaded, about 1.2 s to load, 600 to 700 MB
  while loaded. The 8-bit build matched full precision more closely (same top
  hit on 40 of 40 queries for both, top-10 overlap 80%) but peaked at 1.85 GB
  on a long record and downloads 110 MB more, so 4-bit it is. Its vectors are
  768 numbers, it reads 2,048 tokens, and it covers 100+ languages.
  Weights: Gemma Terms of Use, downloaded from Hugging Face by each Home, not
  shipped in the release.
- **Native engine, not WebAssembly.** onnxruntime-web runs everywhere, but
  measured four times slower and fails at the model's full length (an integer
  overflow at 2,048 tokens). The native engine has builds for Apple-chip
  Macs, Windows and Linux on x64 and arm64. Intel Macs have none: there,
  search uses keywords unless the person picks another provider, and Settings
  says why (`localEnginePlatform`). Local speech runs there, on another engine
  (docs/voice.md).
- **Exact 8-bit math on every x64 processor (2026-12-09).** Without VNNI (AMD
  before Zen 4, Intel before Ice Lake), onnxruntime's fast 8-bit math
  overflows. On GitHub's AMD EPYC 7763 runners, Linux and Windows alike,
  Granite 97M scored 0.999 for every text, and Nomic, Arctic L and BGE-M3
  drifted by up to 0.02. `session.x64quantprecision` fixes it: every model
  gave the same numbers on AMD EPYC 7763 and 9V74 and Intel Xeon 6975P. The
  price is the 8-bit models (not the default) running two to three times
  slower on x64, VNNI or not. It's on for all x64 because Node can't ask
  Windows whether the processor has VNNI, and a wrong answer costs more than
  a slow one (`sessionOptions` in `engine.ts`).
- **Three kinds of choice, grouped (2026-12-08, Trey).** Settings, Search
  offers models on the computer, services where the person only adds an API
  key, and last "Another provider" for any OpenAI-compatible `/embeddings`
  endpoint (Ollama, LM Studio, OpenRouter, Cohere's compatibility API).
  - **On this computer: every model that works, ranked (2026-12-09, Trey:
    "a comprehensive list with a default, best at the top").** 14 models in
    `model.ts`, in order of a test on the owner's tasks: 42 queries that
    describe one of 400 real tasks without its words, scored by mean
    reciprocal rank in the top 10, run on an M3 Max (results file in PR #138).
    EmbeddingGemma 300M q4 stays the default: it tied for best (0.823), was
    the only model with every right task in its top 5, and is the lightest of
    the accurate ones. Harrier 0.6B (0.823), Qwen3 0.6B (0.813, Qdrant's 8-bit
    build) and EmbeddingGemma 2 (0.812) tie it at more memory and time. Then
    Granite English r2 (0.774), Arctic L and M v2, Granite Small English r2,
    Harrier 270M, BGE Small (0.683, the lightest), Nomic v1.5, GTE ModernBERT,
    BGE-M3 and Granite 97M Multilingual (0.583, the smallest multilingual).
    One row per model, its best build. Left out: onnx-community's 8-bit Qwen3
    (broken, vectors at 0.38 cosine to full precision, 0.28 in the test),
    Jina v5 (non-commercial license), models with no ONNX build (Nomic v2).
    The first quick check (a 4-word title finding its own task) ranked them
    wrongly: it measured word overlap, not meaning. All read up to 2,048
    tokens (BGE Small 512), so a search never waits long behind one record.
    Settings shows Speed and Accuracy dots per model, as Voice does, from
    the same test (`speed` and `accuracy` in `model.ts`).
  - **With an API key:** OpenAI, Google Gemini, Voyage AI, Jina AI, Mistral
    (`services.ts`). Each lists exactly the fields it takes: Gemini, Voyage
    and Mistral reject unknown fields, Voyage rejects `encoding_format:
    "float"` (so Ri never sends one), Voyage takes `input_type`, Jina `task`,
    and Gemini's `gemini-embedding-2` takes the same text prompts as
    EmbeddingGemma. Mistral caps a request near 16K tokens, so it gets 4
    records of up to 12,000 characters. Cohere's compatibility API can't
    say query or record, so it's "Another provider".
  - Keys are sealed one per service, so switching back needs none. Another
    provider's key is kept only for the address it was given for.
- **Merged by rank.** Hybrid search fuses the two ranked lists with
  reciprocal-rank fusion (k = 60), not the old 70/30 blend of raw scores:
  cosine similarity and BM25 aren't on one scale, so no fixed weight holds.
  A record both lists find ranks first. Scores are scaled to 0..1.
- **Chats aren't embedded yet.** Keyword search over every message already
  exists (`chat_events_fts`). If meaning search over chats comes, the unit is
  one short card per chat (title, first message, status line, handoff), not
  every event: 119k messages and 79M characters on the owner's Home, mostly
  agent output.

- **Recency is a filter, never part of the order (2026-12-09, Trey).** Search
  is for the whole history, so ⌘K has a time menu (past week, month, year)
  and shows each record's day, and the order stays best match first. Tested on
  the owner's records with 42 searches that each have one right answer: the
  top ten of a fused list differ by about 14%, so a boost big enough to notice
  swamps the match. Fading a quarter of the score over 90 days cut right
  answers in first place from 20 to 12, and from 14 to 2 for records untouched
  for 90 days. Sinking finished work in the half that searches by meaning
  dropped all 11 finished targets out of the top ten, so open-first stays a
  keyword rule. There's no newest-first order either: a search by meaning
  always returns its nearest records however far off, and sorting by date
  would lead with the recent ones that don't match.
- **A record's dates are when it was made and when its content last changed**
  (its newest `entity_versions` row). Never `updated_at`: moving a record in a
  list bumps it too, and so did opening one until several windows
  ([multi-window.md](multi-window.md)). It put 118 of the owner's tasks in the
  past month where 26 had really been made or changed. A team's record saved
  here gets no version when a teammate edits it, so it also goes by when the
  team last changed it (`source.updatedAt`, which a team doesn't bump for
  opening). That counts a status change or a move on the team's board too:
  showing one extra record beats missing an edit. A period keeps a record when
  either date falls in it, so `until` finds what was made in March and edited
  since. The vector index filters before it ranks (`rowid IN`), so a narrowed
  search fills its limit. The `search` action returns both dates and takes
  `since` and `until`, so agents can tell an old note from a current one.

## Pieces

| Piece | File | Does |
| --- | --- | --- |
| Local models | `src/lib/embeddings/local/model.ts` | Each model's revision, files, hashes, pooling, prompts, and platform support |
| Installer | `src/lib/embeddings/local/install.ts` | Resumable, checked download into `<work dir>/search-model/<model>-<revision>`, only the model in use kept |
| Services | `src/lib/embeddings/services.ts` | Each service's address, models, fields and limits |
| Engine | `src/lib/embeddings/local/engine.ts` | The model in a child Node process over IPC |
| Provider | `src/lib/embeddings/provider.ts` | Local, service or another provider, behind one `embed(texts, kind)` |
| Endpoint client | `src/lib/embeddings/custom.ts` | The OpenAI embeddings request, with per-service fields and limits |
| Settings | `src/lib/embeddings/settings.ts` | `<config>/search.json`: the choice, keys sealed with the integration key |
| Space | `src/lib/embeddings/space.ts` | Which model made the stored vectors |
| Index | `src/lib/embeddings/indexer.ts` | Keeps vectors current in the background |
| Search | `src/lib/embeddings/search.ts` | Vector, keyword and fused search |
| Settings UI | `src/components/settings/sections/search-section.tsx`, `src/lib/embeddings/router.ts` | Status and provider choice |

## The engine

The model runs in a child process spawned with `node -e <source>` (the
source is a string in `engine.ts`, so nothing extra ships or is located at
runtime). The child loads `onnxruntime-node` and `@huggingface/tokenizers`
from the installation by absolute path (`runtimeRequire`), tokenizes, keeps
the first tokens up to the model's limit and the end marker, and pools the
graph's output into one vector: EmbeddingGemma's graph pools itself
(`sentence_embedding`), Nomic averages its tokens, BGE takes the first.
BERT-style graphs also get `token_type_ids`, decoders (Qwen3) position ids
and an empty key-value cache, and multimodal graphs (EmbeddingGemma 2) empty
image, video and audio inputs. Pooling is the graph's own output, the first
token, the last token (Qwen3) or the average. Every vector is normalized.

Why a child: native code can crash, the model holds hundreds of MB, and the
server's single thread (better-sqlite3) must never wait on it. A crash fails
the record in progress and the next request starts a new child. Three crashes
in a minute pause it for a minute. It exits after five idle minutes. It gets
only PATH, HOME, temp folders and locale from the environment, never keys or
Home paths. Records go one at a time, and a query goes ahead of records
waiting, so a search waits for at most one record. In the CLI the child is
unreferenced when idle, so `ri agent search` exits as soon as it answers.

Queries and documents get the prompts each model was trained with (in
`model.ts`, for example EmbeddingGemma's `task: search result | query: `).

## The space

`embeddings_space` (one row) names the model and vector size the stored
vectors came from. `embeddings_vec` holds one size, so a different model
means a new space: `resetSpace` drops and remakes the table at the new size
and deletes every `embeddings` row, in one transaction. Search compares a
query's vector only when the active provider's model is the space's
(`spaceMatches`), otherwise it throws `SearchByMeaningUnavailable` and hybrid
search answers with keywords. A Home from before this change has no space row
and its OpenAI vectors (1,536 numbers) are dropped on the first start, since
no key exists to query them.

`scripts/db-rebuild.ts` remakes the new file's vector table at the old file's
size before copying vectors.

## The index

Started by `src/service/startup.ts` in a personal Home's server only (a team runs
no AI). It runs 10 s after start, every 10 minutes, and 1.5 s after a save in
this process (`scheduleEmbedding`, called by the query layer). Each run:

1. If the provider isn't ready, starts the local download (retrying after 5
   minutes, 30 minutes, then every 2 hours) and stops there.
2. `resetSpace` for the active provider (a no-op when it matches).
3. Removes vectors whose record is gone.
4. Collects records with no vector or saved since their vector
   (`julianday(updated_at) >= julianday(embeddings.created_at)`), what this
   process saved first, then newest first. A save from the CLI, which runs no
   index, is found this way.
5. For each: no text, delete the vector. Same text hash, confirm it (bump
   `embeddings.created_at`). Otherwise embed and `persistEmbeddingIfCurrent`,
   which writes only if the record's text is still what was embedded.

A local-model failure on one record skips that record until its text changes.
A custom provider failure stops the run and is shown in Settings, and the
next run tries again.

Saves never call a model, so a save can never fail or wait on one.

## Releases and CI

`onnxruntime-node` ships every platform's build (about 290 MB).
`pruneForeignSearchEngines` (`desktop/package-files.mjs`) keeps only the
release's own, and on Macs drops the duplicate versioned dylib (the binding
loads `libonnxruntime.1.dylib`), so a Mac release grows by about 46 MB. Its
install script only downloads GPU builds, so it's off in `allowBuilds`.
`desktop/native-probe.mjs` loads the kept build at packaging time, and
`desktop/search-smoke.ts` runs one model per way the engine feeds and pools
a graph through each package's own Node in `desktop.yml`, cached until
`model.ts` changes, and checks each against reference scores (8-bit math can
overflow on some older x86 processors). Every model runs in the engine's
real-model test (`RI_SEARCH_MODEL_FIXTURE`). Smokes set
`RI_SEARCH_MODEL_DOWNLOAD=off` so each fixture Home doesn't download 210 MB.
`pnpm dev:reseed` keeps the downloaded model across reseeds.

## Changing the model

Change its entry in `model.ts` (revision, files, prefixes, pooling,
dimensions) and give it a new `space`. Every Home using it starts a new space
and re-indexes on its next start: 10 to 100 ms a record on an Apple-chip Mac.
To add one, add an entry: the engine needs only an ONNX graph with a
`sentence_embedding` or `last_hidden_state` output and a `tokenizer.json`.
