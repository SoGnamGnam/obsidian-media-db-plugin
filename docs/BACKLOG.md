# Backlog

Bulk update, CLI, account sync, time to beat.

- Size: S = ½ day, M = 1-2 days, L = 3-5 days.
- Everything is `todo` unless marked otherwise.
- External API details (BGG, IGDB, Steam, HLTB) are unverified. Check them before starting an epic.

## Roadmap

1. F-1, F-2, epic 1 MVP (bulk update) `done`
2. Epic 2 (CLI) `done`
3. F-3, F-4, F-5, BGG collection and plays `done`
4. BGG-4 (import missing games) `done`
5. BU-1 filters: folder, `lastUpdate` older than N days `done`
6. TTB-1, then a bulk update of the existing game notes `done`
7. TTB-4 (backlog hours) `done`
8. Optional: TTB-2, STEAM-6, resume a cancelled batch, incremental BGG plays, one note per BGG play, skip a source after repeated network errors (Jikan down: about 90 s per note)
9. Postponed: F-6, then epic 5 (Steam). Few games there for now

Ambiguous TMDB titles in `import` (CLI-3): before the next film import, otherwise when needed.

---

## Epic 0: Foundations

### F-1 Batch engine (M) `done`

- [x] `runBatch`: queue, per-group concurrency, `AbortSignal`, progress callback
- [x] `formatBatchReport`: markdown report
- [x] `updateNoteMerging(..., { dryRun: true })`
- [x] Progress UI with cancel button (`BatchProgressModal`; closing it keeps the run going)
- [x] Write the report to a note (vault root, opened from the progress modal)
- [x] Ignore `lastUpdate` when deciding whether a note changed: an up to date note is not written at all

### F-2 Rate limiting (S) `done`

- [x] `RateLimiter` (token bucket), acquired before every attempt, retries included
- [x] BGG: burst 2, then 1 request per 2 s
- [x] One limiter per service, picked by request host in `requestUrlWithRetry` (`RateLimitRegistry`). Covers the `openapi-fetch` clients too; apis on one host share a limit
- [x] `retryOnAccepted`: polls on HTTP 202
- [x] `retryOnAccepted` used for BGG `/collection` and `/plays`
- [x] Limits for the other APIs. Defaults kept below the published limits, which are unverified for Google Books, OMDb, RAWG (quota only)
- [x] Limits configurable in settings ("Rate limits" group, empty field = default)
- [x] Bulk update runs 3 notes at once per data source; the limiter sets the pace

### F-3 Storage for synced data (decision)

The merge never overwrites `userData`, but syncs must update some user fields.

| Option                                       | Pro                         | Con                  |
| -------------------------------------------- | --------------------------- | -------------------- |
| A. Prefixed frontmatter (`bgg_rating`)       | Queryable in Dataview/Bases | Larger frontmatter   |
| B. Managed body section between HTML markers | Fits long lists             | Not queryable        |
| C. Separate notes                            | Most granular               | Many files           |
| D. JSON in the plugin folder                 | Vault untouched             | Invisible to queries |

Proposed: A for aggregates, B for details.

Decided: A, `bgg_*` frontmatter, for aggregates. Play details go in a managed table in the game note (BGG-3).

### F-4 `syncData` property group (M)

- Third group next to API fields and `userData`, owned per provider.
- Metadata updates never touch `syncData`. A sync only touches its own fields.
- Conflict policy setting: source wins, vault wins, newest wins (needs `bgg_syncedAt`), ask.
- Proposed default: source wins on `bgg_*`. Copy to `personalRating` only if empty or 0.
- Decided: BGG always wins. `played` and `owned` follow BGG, `personalRating` = BGG rating × 10 (the vault uses 0-100) when BGG has a rating, `wishlist` stays manual. No policy setting.
- Done as `SYNC_FIELD_PREFIXES` (`utils/SyncProvider.ts`): `bgg_*` keys are no model property, so a merge keeps them, and a recreate now carries them over.

### F-5 `SyncProvider` interface (M)

`APIModel` covers public metadata, `SyncProvider` covers account data. Registered in `main.ts`, keys in `secretStorage`.

Done, smaller than sketched: `SyncProvider { id, name, sync({ dryRun, account }) }` returning summary, report and json. Matching and note creation stay inside each provider until a second one (Steam) shows what is shared.

```ts
interface SyncProvider {
	fetchLibrary(): Promise<Result<ExternalEntry[], MDBError>>;
	match(entry: ExternalEntry, index: VaultMediaIndex): MatchResult; // exact | fuzzy | none
	applyToNote(file: TFile, entry: ExternalEntry): Promise<Result<MergeSummary, MDBError>>;
	createNoteFor(entry: ExternalEntry): Promise<Result<TFile, MDBError>>;
}
```

### F-6 External id matching (M)

Game notes use RAWG or IGDB ids. Steam uses its own. Lookup order:

1. `steamAppId` in frontmatter, also settable by hand
2. IGDB `external_games`, or RAWG `/games/{id}/stores` (Steam appid from the store URL)
3. Fuzzy title match (strip ™, ®, "Remastered") plus year or platform
4. Ambiguous matches: confirm in `SelectModal`

Save the result to frontmatter. Index both ids in `VaultMediaIndex`.

### F-7 Sync triggers (S)

- MVP: commands "Sync X" and "Sync this note"
- Later: on startup (debounced), every N hours (`registerInterval`), ribbon menu

---

## Epic 1: Bulk update

### BU-1 Note selection `partial`

- [x] MVP: by media type, matched on frontmatter `type`. One command, "Bulk update notes", with a type checklist and a match count instead of one command per type
- [x] Filters in the modal and in the CLI `bulk`, with a live match count: folder (subfolders included) and `lastUpdate` at least N days old. Notes without a readable `lastUpdate` count as old
- Known limit: a merge leaves an up-to-date note untouched, `lastUpdate` included, so the age filter picks it again next time
- Later: file explorer selection (`files-menu`), data source, query

### BU-2 Update mode `done`

Picked in the bulk update modal.

- [x] Merge (default): keeps manual edits (`updateNoteMerging`)
- [x] Selected fields only: merge limited to a field checklist (`onlyProperties`); other keys untouched, no image download unless `image` is picked
- [x] Recreate from template, in place (`recreateNoteInPlace`): the file keeps its path, so links survive; body and non-model keys replaced, `userData` kept. A real run needs a second click showing the note count. Dry run reports the frontmatter diff and a `note body` line count
- Dropped: "overwrite metadata". The existing single-note command recreates the file but keeps `userData` and extra keys, so in bulk it adds nothing over merge, and a title change would rename the file

### BU-3 Safety (M)

- [x] Dry run with a per-note diff: "Changes" section in the report, a field | before | after table per changed note (also for real runs). `lastUpdate` is left out, long values are cut at 80 characters
- Resume a cancelled batch (state in `data.json`)
- [x] Skip and report notes with a missing id or `dataSource`. Disabled sources still update: `queryDetailedInfoById` uses every api

### BU-4 Request batching `done`

BGG `/thing?id=1,2,3`, up to 20 ids per request.

- [x] `BatchLookupAPIModel` (`getByIds`, `maxIdsPerRequest`), implemented by `BoardGameGeekAPI`; `getById` reuses it
- [x] Bulk update fetches each chunk lazily through `ChunkedLookup`: progress stays per note, a cancel skips the chunks not yet fetched
- [x] BGG search capped at 20 results, so its thumbnail lookup fits in one `/thing` request
- Candidates for later: other apis with multi id endpoints (MusicBrainz, IGDB `where id = (...)`, VNDB filters)

### BU-5 Tests `done` for the MVP

Selection, full batch against a mocked API, cancellation, report (`tests/bulk-update-helper.test.ts`).

---

## Epic 2: CLI

Run plugin operations from a terminal or script, without modals.

### Constraints

- Plugins add commands with `Plugin.registerCliHandler(command, description, flags, handler)`, available since 1.12.2.
- The CLI drives the desktop app. If Obsidian is closed, the first command launches it. The plugin must be enabled in the vault. No headless mode.
- User setup: installer 1.12.7+, then Settings → General → Command line interface.
- Before 1.15.1, slow commands could print nothing when called from a script. Commands that hit an API are slow, so scripts need 1.15.1+.
- Handlers return a string and cannot set an exit code. Errors go in the output.
- `obsidian command id=...` already runs the existing plugin commands, but most open a modal.

### CLI-1 Requirement and spike (S) `done`

- [x] `minAppVersion` 1.12.0 → 1.12.4, the first public release with the CLI (`manifest.json`, `manifest-beta.json`)
- [x] README: setup steps, 1.15.1+ for scripting
- [x] `CliHelper`: registers nothing on mobile or without `registerCliHandler`; `wrapCliCommand` turns throws into error output; `format=json` envelope
- [x] First read-only command: `obsidian-media-db-plugin:apis`
- [x] Spike, run on Obsidian 1.16.2 (installer 1.14.4), Windows, then removed:
    - Exit code is always 0: for error output, a throwing handler, a rejected promise, an unknown command and a missing required flag alike. Scripts can only check the output
    - A handler that throws or rejects does not break the CLI: it prints `Error: <message>`. `wrapCliCommand` is still worth it for the json envelope and for not printing internal messages
    - `required: true` flags are checked by the CLI before the handler runs, with a usage line
    - No timeout seen: 30 s and 120 s handlers answer normally
    - No truncation seen: 100k lines (0 s) and 1M lines, about 13 MB (2 s), arrive whole
    - Running from a shell needs `Obsidian.com` from the install folder (`%LOCALAPPDATA%\Programs\Obsidian`) on the PATH; `plugin:reload id=<id>` reloads the plugin after a build

### CLI-2 Non-interactive core (M) `done`

- [x] `CliCommands`: explicit parameters in, `Result` out, no `Modal` or `Notice`. Anything the UI would ask is a flag or an error
- [x] `MediaDbFileHelper.resolveNoteTarget`: folder, file name and existing note, checked before anything could prompt. `createMediaDbNoteFromModel` returns the file
- [x] Never overwrite without `overwrite`: `create` over an existing note errors unless `merge` or `overwrite`; `mode=recreate` needs `overwrite` outside a dry run
- [x] `update` and `bulk` reuse `BulkUpdateHelper.run`, the same engine as the modal
- [x] Output: text by default, `format=json` returns `{ ok, data }` or `{ ok, error: { kind, message } }`. No API keys printed
- [x] Live tested on the vault through the CLI: search, create refusal, update dry run (merge, fields, json), recreate guard, bulk dry run
- [x] Found while testing: MAL apis let network errors escape as exceptions (now `Network` errors like the other apis), and a thrown error lost its message in batch reports and CLI output (now `Unexpected error: <message>`)
- `BulkImportHelper` (the modal flow) is unchanged; the CLI import has its own non-interactive engine, `FolderImporter`

### CLI-3 Commands

Candidates, to be picked after CLI-1. Ids follow `<plugin-id>:<action>`.

| Action           | Flags                                                                                   | Needs               |
| ---------------- | --------------------------------------------------------------------------------------- | ------------------- |
| `apis`           | none                                                                                    | CLI-1, `done`       |
| `search`         | `query`, `type` or `api`                                                                | CLI-2, `done`       |
| `create`         | `api`, `id`, `overwrite`, `merge`, `open`                                               | CLI-2, `done`       |
| `update`         | `path`, `mode`, `fields`, `dry-run`, `overwrite`                                        | CLI-2, `done`       |
| `import`         | `folder`, `api`, `field`, `lookup`, `append`, `merge`, `overwrite`, `dry-run`, `report` | CLI-2, `done`       |
| `import-missing` | `provider`, `status`, `expansions`, `ids`, `user`, `dry-run`, `report`                  | BGG-4, `done` (bgg) |
| `bulk`           | `type`, `folder`, `older-than`, `mode`, `fields`, `dry-run`, `overwrite`, `report`      | Epic 1, `done`      |
| `sync`           | `provider`, `user`, `dry-run`, `report`                                                 | F-5, `done` (bgg)   |
| `backlog`        | `report`                                                                                | TTB-4, `done`       |

```sh
obsidian vault=Media obsidian-media-db-plugin:create api=BoardGameGeekAPI id=224517 format=json
```

`import` `done` (`FolderImporter`, `utils/FolderImport.ts`): by title it takes only a single exact match (case, accents and punctuation ignored, English title too); the note's `year` breaks ties; otherwise the note fails with up to 5 candidate ids. Existing targets follow `merge` / `overwrite`, Media DB notes in the folder are skipped, source notes are never modified. Live tested in dry run.

Open: TMDB often has several entries with the same title and year (a film and a short), so ambiguous titles are common. If that gets in the way: prefer the most popular result, or let `field` also read an id column alongside the title.

---

## Epic 3: BGG sync

One way, BGG to vault: the API cannot log plays. Needs the application token, already enforced by `BoardGameGeekAPI`.

Endpoints (XML API2):

- `/collection?username=X&stats=1`: status, `numplays`, rating, comment. Filters: `own`, `played`, `rated`, `subtype`, `excludesubtype`, `modifiedsince`. Returns 202 while queued
- `/plays?username=X&mindate&maxdate&page=N`: 100 per page, with players, scores, location, duration
- `/thing?id=...`: details for missing games
- Out of scope: `showprivate=1` (price, purchase date), needs a login cookie

### BGG-1 Settings (S)

Username, what to import (own, played, rated, wishlist), conflict policy.

`done`: username only ("BoardGameGeek sync" group). The whole collection is read; there is no conflict policy (F-4).

### BGG-2 Collection to notes (M)

- Fields: `bgg_rating`, `bgg_owned`, `bgg_status`, `bgg_wishlistPriority`, `bgg_numPlays`, `bgg_comment`, `bgg_syncedAt`
- `played = numPlays > 0` or rated on BGG (live preview: 24 rated games without logged plays would have lost `played`)
- `personalRating` follows the conflict policy. BGG uses 1-10, check the vault scale
- `done` (`utils/BggCollectionSync.ts`): commands "Preview BoardGameGeek collection sync" and "Sync BoardGameGeek collection" write and open a report note; CLI `sync provider=bgg [user] [dry-run] [report]`. Notes are matched by `dataSource: BoardGameGeekAPI` + `id`; only changed keys are written, with `bgg_syncedAt`. No `bgg_owned`: `owned` itself follows BGG. Games without a note are listed in the report (BGG-4)

### BGG-3 Plays (L)

- Proposed: managed table in the game note, plus `bgg_firstPlayed`, `bgg_lastPlayed`, `bgg_wins`, `bgg_totalPlayMinutes`
- Alternative: one note per play, players as links. Better cross-game stats, many files
- Incremental via `mindate`, dedupe by play id
- `done` (`utils/BggPlays.ts`), part of the same sync: all plays are read each time (`/plays`, every page; deduped by id, not incremental yet), then per game note `bgg_firstPlayed`, `bgg_lastPlayed`, `bgg_wins` (plays the user won), `bgg_totalPlayMinutes`, and a "Plays" table between `<!-- mdb-sync:bgg-plays -->` markers at the end of the body (date, players with winners in bold and the user as "me", minutes, location, notes). A logged play makes the game `played`. Text outside the markers is never touched; a recreate keeps the block. Live preview: 391 plays, 107 notes get a table, 12 plays belong to games without a note

### BGG-4 Import missing games (M)

`done` (`utils/BggMissingImport.ts`): command "Import missing BoardGameGeek games", CLI `import-missing provider=bgg [status] [expansions] [ids] [user] [dry-run] [report]`.

- Checklist (`BggImportModal`) filtered by owned, played or rated, wanted, other; default owned and played. The CLI imports without asking
- Expansions excluded by default. They are told apart with a second `/collection` request (`subtype=boardgameexpansion`)
- Games looked up 20 per `/thing` request; a new note gets its `bgg_*` fields, `owned`, `played`, `personalRating` and plays table right away, and `wishlist: true` for a wishlist game (later syncs leave `wishlist` alone)
- An existing note at the target path is reported as an error, never replaced
- Not covered: games with logged plays that are not in the collection; linking an expansion to its base game

### BGG-6 Removed games (S)

Set `bgg_owned: false`. Never delete the note.

`done` within BGG-2: a note whose game is not in the collection gets `owned: false` (and `bgg_status: []` if it had one); `played` is not touched.

---

## Epic 4: Time to beat

RAWG `playtime` is a generic average.

| Source                    | Reliability | Notes                                                 |
| ------------------------- | ----------- | ----------------------------------------------------- |
| IGDB `game_time_to_beats` | High        | Official, already integrated. Less coverage than HLTB |
| HLTB, unofficial endpoint | Low         | Best data. Breaks often, ToS risk                     |
| Manual fields + HLTB link | High        | No automation                                         |

- **TTB-1 (M)** `done`
    - [x] IGDB lookup inside `getById` of RAWG and IGDB, always; one setting turns it off. Fields in hours: `ttb_main`, `ttb_extra`, `ttb_complete`
    - [x] RAWG cross-match: Steam appid from `/games/{id}/stores` against IGDB `external_games`, else same title and release year at most one apart. In doubt, no match
    - [x] Editions, ports and remasters share their times: the IGDB entry with the most submissions wins. Times over 1000 hours, or that contradict the others, are dropped
    - [x] Unknown times are `undefined`, never 0: left out of new notes, and an update keeps the value already in the note
    - [x] Live check, read only, on the RAWG notes of the vault. `external_game_source = 1` is Steam
- **TTB-2 (M, optional)** HLTB behind a `TimeToBeatProvider` interface, off by default
- **TTB-3 (S)** `done` Existing notes: bulk update with only the `ttb_*` fields selected
- **TTB-4 (S)** `done` Backlog hours (`utils/GameBacklog.ts`): sum of `ttb_main` over unplayed games, split into owned, wishlist and other. Command "Show game backlog hours" writes and opens `MDB - game backlog.md`, refreshed in place; CLI `backlog [report]`

---

## Epic 5: Steam

Official Web API. Needs an API key, a SteamID64 and public game details, otherwise responses are empty.

Endpoints:

- `IPlayerService`: `GetOwnedGames`, `GetRecentlyPlayedGames`
- `ISteamUserStats`: `GetPlayerAchievements`, `GetSchemaForGame`, `GetGlobalAchievementPercentagesForApp`
- `ISteamUser`: `GetPlayerSummaries`, `ResolveVanityURL`

Tasks:

- **STEAM-1 (S)** Settings: key, SteamID or vanity URL, include never-launched games
- **STEAM-2 (M)** Match library to notes (F-6)
- **STEAM-3 (M)** Per-game stats: `steam_playtimeHours`, `steam_lastPlayed`, `steam_achievements`, `steam_completion`. Managed section with latest and 5 rarest unlocked. Options: full list, frontmatter only
- **STEAM-4 (M)** Import missing games, same flow as BGG-4. Filters: hours played, played or not
- **STEAM-6 (M, optional)** `SteamAPI` metadata source via store `appdetails` (unofficial)

---

## Open questions

1. Sync triggers: manual only, or also periodic and on startup?
