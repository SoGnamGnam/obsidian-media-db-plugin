## Obsidian Media DB Plugin

A plugin that queries online databases for movies, series, anime, manga, books, comics, games, visual novels, music and board games, and imports the results into your vault as notes with their metadata as properties.

> [!NOTE]
> This is a personal fork of [mProjectsCode/obsidian-media-db-plugin](https://github.com/mProjectsCode/obsidian-media-db-plugin). It has features the original does not have (time to beat, BoardGameGeek sync, command line, bulk updates that keep your edits, and more), and it is not in the Obsidian community plugin list.

### Contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Commands](#commands)
- [Media types and properties](#media-types-and-properties)
- [APIs](#apis)
- [Templates](#templates)
- [Property mappings](#property-mappings)
- [Updating notes](#updating-notes)
- [Importing a folder](#importing-a-folder)
- [BoardGameGeek account](#boardgamegeek-account)
- [Time to beat](#time-to-beat)
- [Command line](#command-line)
- [Settings](#settings)
- [Reports and generated notes](#reports-and-generated-notes)
- [Development](#development)

### Installation

Needs Obsidian 1.12.4 or newer. Build the plugin with [Bun](https://bun.sh):

```sh
bun install
bun run build
```

Then copy the three files from `dist/` into your vault and enable **Media DB** in `Settings → Community plugins`:

```
[path to your vault]
|_ .obsidian
   |_ plugins
      |_ obsidian-media-db-plugin
         |_ main.js
         |_ manifest.json
         |_ styles.css
```

> [!WARNING]
> The fork has the same plugin id as the original. Installing or updating _Media DB_ from inside Obsidian replaces it with the original version.

### Quick start

1. In the plugin settings, add the keys of the APIs you want to use. Several work without one, see [APIs](#apis).
2. Run `Create entry`, type a title and pick the media types to search. The database icon in the left ribbon opens the advanced search, where you pick the APIs instead.
3. Select one or more results. Entries you already have are marked _Already in vault_.
4. Check the preview and confirm. The note is created in the folder of its media type.

If the note already exists, you can cancel, overwrite it, or update it: updating refreshes the API properties and keeps your own properties and the note body.

For seasons, search a series with the `Season` type and then tick the seasons you want; each one becomes a note.

### Commands

In the command palette, all under `Media DB`:

| Command                                          | What it does                                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `Create entry`                                   | Searches by title in the media types you pick                                                      |
| `Create entry (<media type>)`                    | The same with one media type already picked; there is one command per type, handy for hotkeys      |
| `Create entry (advanced search)`                 | Searches by title in the APIs you pick                                                             |
| `Create entry by id`                             | Imports one entry from its [id](#finding-an-id)                                                    |
| `Insert link`                                    | Searches, then inserts a link to the web page of the result at the cursor, without creating a note |
| `Update metadata (keep manual edits)`            | Refreshes the open note in place, see [Updating notes](#updating-notes)                            |
| `Update metadata`                                | Rebuilds the open note from the API, keeping its body and extra properties                         |
| `Update open note (this will recreate the note)` | Rebuilds the open note from the API and the template                                               |
| `Bulk update notes`                              | Refreshes many notes at once                                                                       |
| `Preview BoardGameGeek collection sync`          | Writes a report of what the sync would change, and nothing else                                    |
| `Sync BoardGameGeek collection`                  | Mirrors your collection and plays into the board game notes                                        |
| `Import missing BoardGameGeek games`             | Creates notes for the games of your collection that have none                                      |
| `Show game backlog hours`                        | Adds up the hours needed to beat your unplayed games, see [Time to beat](#time-to-beat)            |

Right-click a folder and choose `Import folder as Media DB entries` to [import a folder](#importing-a-folder).

### Media types and properties

Every note has `type`, `subType`, `title`, `englishTitle`, `year`, `dataSource` (the API it comes from), `url`, `id`, `image`, `lastUpdate` and `tags`. The rest depends on the media type. What gets filled in depends on the API.

| Media type         | `type`         | API properties                                                                                                                                                                                                                                           | Your properties                            |
| ------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Board game         | `boardgame`    | `genres`, `onlineRating`, `complexityRating`, `minPlayers`, `maxPlayers`, `minAge`, `playtime`, `publishers`, `bggRank`, `mechanics`, `expansions`, `designers`, `artists`, `released`                                                                   | `played`, `personalRating`                 |
| Book               | `book`         | `author`, `plot`, `genres`, `pages`, `onlineRating`, `isbn`, `isbn13`, `publisher`, `language`, `released`                                                                                                                                               | `read`, `lastRead`, `personalRating`       |
| Comic, manga       | `comicManga`   | `plot`, `alternateTitles`, `genres`, `authors`, `chapters`, `volumes`, `onlineRating`, `released`, `status`, `publishers`, `publishedFrom`, `publishedTo`                                                                                                | `read`, `lastRead`, `personalRating`       |
| Game, visual novel | `game`         | `developers`, `publishers`, `genres`, `onlineRating`, `platforms`, `playtime`, `ttb_main`, `ttb_extra`, `ttb_complete`, `released`, `releaseDate`                                                                                                        | `played`, `personalRating`                 |
| Movie              | `movie`        | `japaneseTitle`, `plot`, `genres`, `director`, `writer`, `studio`, `duration`, `onlineRating`, `actors`, `released`, `country`, `boxOffice`, `ageRating`, `streamingServices`, `premiere`, `budget`, `revenue`                                           | `watched`, `lastWatched`, `personalRating` |
| Music release      | `musicRelease` | `genres`, `artists`, `language`, `rating`, `releaseDate`, `albumDuration`, `trackCount`, `tracks`                                                                                                                                                        | `personalRating`                           |
| Series             | `series`       | `japaneseTitle`, `plot`, `genres`, `writer`, `studio`, `episodes`, `duration`, `onlineRating`, `actors`, `released`, `country`, `ageRating`, `streamingServices`, `airing`, `airedFrom`, `airedTo`, `createdBy`, `networks`, `numberOfSeasons`, `status` | `watched`, `lastWatched`, `personalRating` |
| Season             | `season`       | `seasonNumber`, `seasonTitle`, `episodes`, `plot`, `genres`, `writer`, `studio`, `duration`, `onlineRating`, `actors`, `released`, `streamingServices`, `airing`, `airedFrom`, `airedTo`                                                                 | `watched`, `lastWatched`, `personalRating` |

_Your properties_ are created empty and are yours to fill in: metadata updates never overwrite them. Only the BoardGameGeek sync writes to `played` and `personalRating` of board games.

In `tags` the plugin writes one tag, such as `mediaDB/tv/movie`. Tags you add, in the note or in its template, are kept by every kind of update. Only tags under `mediaDB/` belong to the plugin and are replaced.

Board game notes also get the description of the game in the note body.

### APIs

| Name in the plugin | Source                                                                     | Media types                           | Key                                                                                                                                      | Default rate limit (requests per second, burst) | SFW filter |
| ------------------ | -------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| `OMDbAPI`          | [OMDb](https://www.omdbapi.com/)                                           | movies, series, games                 | [Free key](https://www.omdbapi.com/apikey.aspx), 1000 requests a day                                                                     | 5, 5                                            | No         |
| `TMDBMovieAPI`     | [TMDB](https://www.themoviedb.org/)                                        | movies                                | [API Read Access Token](https://www.themoviedb.org/settings/api) (not the shorter API key)                                               | 20, 20                                          | Yes        |
| `TMDBSeriesAPI`    | TMDB                                                                       | series                                | Same as above                                                                                                                            | Shared with TMDB                                | Yes        |
| `TMDBSeasonAPI`    | TMDB                                                                       | seasons                               | Same as above                                                                                                                            | Shared with TMDB                                | Yes        |
| `MALAPI`           | [MyAnimeList](https://myanimelist.net) through [Jikan](https://jikan.moe/) | anime: movies, specials, series, OVAs | No                                                                                                                                       | 1, 3                                            | Yes        |
| `MALAPI Manga`     | MyAnimeList through Jikan                                                  | manga, manhwa, manhua, novels         | No                                                                                                                                       | Shared with `MALAPI`                            | Yes        |
| `ComicVineAPI`     | [Comic Vine](https://comicvine.gamespot.com)                               | comics (volumes, not single issues)   | [Free key](https://comicvine.gamespot.com/api/)                                                                                          | 1, 2                                            | No         |
| `OpenLibraryAPI`   | [Open Library](https://openlibrary.org)                                    | books                                 | No                                                                                                                                       | 1, 2                                            | No         |
| `GoogleBooksAPI`   | [Google Books](https://books.google.com/)                                  | books                                 | Optional, from the [Google Cloud console](https://console.cloud.google.com/). Without one you use a shared quota that is often exhausted | 5, 5                                            | No         |
| `RAWGAPI`          | [RAWG](https://rawg.io)                                                    | games                                 | [Free key](https://rawg.io/apidocs)                                                                                                      | 5, 5                                            | No         |
| `IGDBAPI`          | [IGDB](https://www.igdb.com)                                               | games                                 | Client id and secret, see [below](#igdb-credentials)                                                                                     | 4, 4                                            | No         |
| `VNDB API`         | [VNDB](https://vndb.org)                                                   | visual novels (as games)              | No                                                                                                                                       | 0.6, 5                                          | Yes        |
| `BoardGameGeekAPI` | [BoardGameGeek](https://boardgamegeek.com)                                 | board games                           | [Application token](https://boardgamegeek.com/applications), needs an [account](https://boardgamegeek.com/join/)                         | 0.5, 2                                          | No         |
| `MusicBrainz API`  | [MusicBrainz](https://musicbrainz.org/)                                    | music releases                        | No                                                                                                                                       | 1, 1                                            | No         |

Requests over the rate limit wait for their turn, and temporary server errors are retried. The limits can be changed in the settings.

Keys are kept in Obsidian's secret storage. The settings file holds only the name of each secret.

Good to know:

- MyAnimeList is sometimes very slow or unreachable. Search the title the anime has there, which is usually the Japanese one: "Kimetsu no Yaiba" instead of "Demon Slayer".
- MusicBrainz accepts its search syntax in place of a title: `artist:"Lady Gaga" AND primarytype:"album"` for the albums of an artist, or `artist:"Lady Gaga" AND releasegroup:"Poker face"` for one release.
- TMDB lists the streaming services of the region of your system language, or of the US when there is none.

#### IGDB credentials

1. Sign in to the [Twitch developer console](https://dev.twitch.tv/console) with a Twitch account that has two-factor authentication on.
2. Register an application: any name, `http://localhost` as OAuth redirect URL, client type _Confidential_.
3. Open the application, copy the client id and create a client secret.
4. Add both in the plugin settings, under _API Keys_.

#### Finding an id

`Create entry by id`, the folder import and the command line take the id the API uses. The `search` command of the [command line](#command-line) prints it for every API. Otherwise:

| API                    | Where to find the id                                                | Example                                                        |
| ---------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| OMDb                   | IMDb URL                                                            | `imdb.com/title/tt3748528/` → `tt3748528`                      |
| TMDB movies and series | URL, only the number                                                | `themoviedb.org/movie/603-the-matrix` → `603`                  |
| TMDB seasons           | Series id, `/season/`, season number                                | `1399/season/2`                                                |
| MyAnimeList            | URL                                                                 | `myanimelist.net/anime/18153/…` → `18153`                      |
| Comic Vine             | URL                                                                 | `comicvine.gamespot.com/boule-bill/4050-70187/` → `4050-70187` |
| Open Library           | URL path of a work or an edition, or `/isbn/` and the ISBN          | `/works/OL45804W`, `/books/OL3567303M`                         |
| Google Books           | `id` in the URL                                                     | `books.google.com/books?id=<id>`                               |
| RAWG                   | Last part of the URL                                                | `rawg.io/games/portal-2` → `portal-2`                          |
| IGDB                   | The number, not the name in the URL; the `search` command prints it |                                                                |
| VNDB                   | URL                                                                 | `vndb.org/v17` → `v17`                                         |
| BoardGameGeek          | URL                                                                 | `boardgamegeek.com/boardgame/13/catan` → `13`                  |
| MusicBrainz            | URL of the release group                                            | `musicbrainz.org/release-group/<id>`                           |

### Templates

Each media type can have a template note, set in its section of the settings. Its body goes after the properties of every new note, and its own properties are added to them. When both have the same property, the value from the API wins, except for `tags`, which are combined.

Tags in the template are replaced with the data of the entry:

| Tag                  | Result                            |
| -------------------- | --------------------------------- |
| `{{ title }}`        | The value                         |
| `{{ LIST:genres }}`  | A list, one `- element` per line  |
| `{{ ENUM:genres }}`  | `element 1, element 2, element 3` |
| `{{ FIRST:genres }}` | The first element                 |
| `{{ LAST:genres }}`  | The last element                  |

`LIST`, `ENUM`, `FIRST` and `LAST` only work on properties that hold a list. Any property of the [media type](#media-types-and-properties) can be used, except `tags`. Use the original names, also for properties you renamed in the mappings. Your own properties need the prefix `userData.`, as in `{{ userData.personalRating }}`.

For example, a movie template:

```markdown
---
status: to watch
---

# {{ title }} ({{ year }})

Directed by {{ ENUM:director }}

> {{ plot }}

**Cast**

{{ LIST:actors }}
```

**File names** use the same tags. The default is `{{ title }} ({{ year }})`, and `{{ title }} (by {{ ENUM:artists }} - {{ year }})` for music. Missing values are left out, and characters that are not allowed in file names are replaced or removed.

**Templater**: with the integration on and the [Templater](https://github.com/SilentVoid13/Templater) plugin installed, Templater runs on the new note. The entry is available to it as `media`, for example `<% media.title %>`. Templater can run arbitrary code, so only use templates you trust.

The author of the original plugin published [some templates](https://github.com/mProjectsCode/obsidian-media-db-templates).

### Property mappings

At the bottom of the settings, each media type has a table with its properties. For each one you choose:

- `default`: keep the original name
- `remap`: use the name you type. Only letters and underscores are allowed, and it cannot be the name of another property
- `remove`: leave the property out
- **Wikilink**: write the value as `[[value]]`. In a list, each element becomes a link. Useful for `genres`, `director` or `developers`

Press **Save** in each table you change. `type`, `id`, `dataSource` and `lastUpdate` cannot be changed, because the plugin uses them to recognise its notes.

New mappings also reach the existing notes the next time they are updated with a merge:

- A property under its original name is renamed. If you change one custom name into another, the old one stays in the notes.
- A property set to `remove` is deleted from the notes, also when it is one of yours, such as `personalRating`. For `tags`, only the tag of the plugin goes.

### Updating notes

A note can be updated in three modes. `Update metadata (keep manual edits)` uses the first, `Bulk update notes` and the command line offer all of them:

| Mode       | API properties         | Your properties | Properties you added     | Note body                |
| ---------- | ---------------------- | --------------- | ------------------------ | ------------------------ |
| `merge`    | Refreshed              | Kept            | Kept                     | Kept                     |
| `fields`   | Only the ones you pick | Kept            | Kept                     | Kept                     |
| `recreate` | Refreshed              | Kept            | Replaced by the template | Replaced by the template |

- A note that is already up to date is not written, so its `lastUpdate` does not change either.
- `recreate` keeps the file, and with it the links to it. Your tags, the `bgg_*` properties and the plays table are kept too.
- A value the API does not know, such as a missing time to beat, does not clear the one in the note.

**`Bulk update notes`** asks for the mode, the media types, and optionally a folder (with its subfolders) and a minimum number of days since the last update. **Dry run** is on by default and only writes a report. Turn it off to apply the changes. The update can be cancelled while it runs.

The two older commands, `Update metadata` and `Update open note`, ask before they replace the file. They name it after the file name template, so on a note you renamed they create a second note. `Update metadata (keep manual edits)` does not have this problem.

### Importing a folder

This turns a folder of existing notes, for example from a CSV import, into Media DB notes. Each note needs a text property with the title or the id of the entry.

1. Right-click the folder and choose `Import folder as Media DB entries`.
2. Pick the API, whether to look up by title or by id, and the name of the property.
3. Choose whether to append the content of the old note to the new one. Its properties are carried over too, but the API ones win when the names are the same. Tags are combined.
4. When looking up by title, pick the right result for each note, or skip it.

The original notes stay where they are, and subfolders are not read. Notes that failed or were skipped are listed in an error report.

The `import` command of the [command line](#command-line) does the same without asking anything.

### BoardGameGeek account

Set your username under _BoardGameGeek sync_ and the application token under _API Keys_. The plugin only reads from BoardGameGeek and never writes to it.

**`Sync BoardGameGeek collection`** updates the board game notes that came from BoardGameGeek:

| Property                                                                          | Value                                                              |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `owned`                                                                           | Whether you own the game; `false` when it is not in the collection |
| `played`                                                                          | Whether it has logged plays or a rating                            |
| `personalRating`                                                                  | Your rating × 10. Left as it is when you have not rated the game   |
| `bgg_rating`, `bgg_status`, `bgg_wishlistPriority`, `bgg_numPlays`, `bgg_comment` | As they are in the collection                                      |
| `bgg_firstPlayed`, `bgg_lastPlayed`, `bgg_wins`, `bgg_totalPlayMinutes`           | From the logged plays                                              |
| `bgg_syncedAt`                                                                    | When the sync last changed the note                                |

For these properties BoardGameGeek wins over what is in the note. `wishlist` is never touched. Games with logged plays also get a table of them at the end of the note, between `<!-- mdb-sync:bgg-plays -->` markers: text outside the markers is safe, text inside is replaced.

Run `Preview BoardGameGeek collection sync` first to see what would change.

**`Import missing BoardGameGeek games`** lists the collection games without a note, filtered by owned, played, wanted and other, with or without expansions. The ones you pick are created already synced.

### Time to beat

Games from RAWG and IGDB can carry the hours it takes to beat them, from the times submitted to IGDB: `ttb_main` (credits only), `ttb_extra` (with some extras) and `ttb_complete` (100%).
This needs the [IGDB credentials](#igdb-credentials), also for RAWG games.

A RAWG game is matched by its Steam link, or else by the same title and release year. Without a sure match, or when IGDB has no times, the properties are left out, and values already in the note stay. `Bulk update notes` fills them in for existing notes. The lookup can be turned off in the settings.

The command `Show game backlog hours` adds up `ttb_main` over the games not marked as `played` and lists them, shortest first, in the note `MDB - game backlog.md`. `owned: true` and `wishlist: true` in the notes split them into groups. Running it again refreshes the list; text you add outside its markers stays.

### Command line

Some features can be run from a terminal through the Obsidian command line interface (CLI), without opening a modal. This is desktop only.

Setup:

1. Use Obsidian 1.12.7 or newer (installer included), then enable it in `Settings → General → Command line interface`.
2. Keep this plugin enabled in the vault. If Obsidian is closed, the first command starts it.
3. For scripts use Obsidian 1.15.1 or newer: older versions can print nothing for slow commands, and anything that queries an API is slow.

Commands are named `obsidian-media-db-plugin:<action>`:

| Command                                                                                                                                         | What it does                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `obsidian-media-db-plugin:apis`                                                                                                                 | Lists the APIs with their status and media types                                                                                                                                                                                                                                                                           |
| `obsidian-media-db-plugin:search query=<text> [type=<a,b>] [api=<a,b>]`                                                                         | Searches the APIs; prints the `api` and `id` that `create` takes, and the note if it is already in the vault                                                                                                                                                                                                               |
| `obsidian-media-db-plugin:create api=<name> id=<id> [merge \| overwrite] [open]`                                                                | Creates the note. If it already exists: `merge` refreshes it keeping your edits, `overwrite` replaces it, neither is an error                                                                                                                                                                                              |
| `obsidian-media-db-plugin:update path=<note> [mode=merge\|fields\|recreate] [fields=<a,b>] [dry-run] [overwrite]`                               | Refreshes one note, like _Bulk update notes_ for a single note. `mode=recreate` needs `overwrite` unless it is a `dry-run`                                                                                                                                                                                                 |
| `obsidian-media-db-plugin:import folder=<path> api=<name> field=<property> [lookup=title\|id] [append] [merge \| overwrite] [dry-run] [report]` | Turns the notes of a folder (not its subfolders) into Media DB notes. A title is only taken when exactly one result has that title (the note's `year` breaks ties); otherwise the note is reported with the candidate ids, to import by id                                                                                 |
| `obsidian-media-db-plugin:sync provider=bgg [user=<name>] [dry-run] [report]`                                                                   | Mirrors your BoardGameGeek collection into the board game notes: `bgg_*` properties, and `owned`, `played` (logged plays or a rating) and `personalRating` (BGG rating × 10) follow BGG; logged plays add `bgg_firstPlayed`, `bgg_lastPlayed`, `bgg_wins`, `bgg_totalPlayMinutes` and a Plays table at the end of the note |
| `obsidian-media-db-plugin:import-missing provider=bgg [status=<a,b>] [expansions] [ids=<a,b>] [user=<name>] [dry-run] [report]`                 | Creates the notes of the BoardGameGeek collection games not in the vault yet, with their `bgg_*` properties and plays. `status` takes `owned`, `played` (or rated), `wanted`, `other` or `all`, by default `owned,played`; expansions are left out unless asked for. An existing note is never touched                     |
| `obsidian-media-db-plugin:bulk [type=<a,b>] [folder=<path>] [older-than=<days>] [mode=…] [fields=…] [dry-run] [overwrite] [report]`             | Refreshes every note of the given types and prints the report. `folder` includes subfolders; `older-than` takes the notes whose `lastUpdate` is at least that many days old or missing (a note found up to date is not rewritten, so its `lastUpdate` stays old); `report` also writes it to the vault                     |
| `obsidian-media-db-plugin:backlog [report]`                                                                                                     | Prints the hours it takes to beat the unplayed games, split into owned, wishlist and other; `report` also writes `MDB - game backlog.md`                                                                                                                                                                                   |

Add `format=json` to get `{ "ok": true, "data": ... }` or `{ "ok": false, "error": { "kind": ..., "message": ... } }`. The exit code is always 0, also when a command fails or does not exist, so scripts must check the output: `ok` in json, or a leading `Error` in text.

```sh
obsidian vault=Media obsidian-media-db-plugin:apis format=json
```

More examples:

```sh
# find a game and create its note
obsidian vault=Media obsidian-media-db-plugin:search query="Hades" type=game
obsidian vault=Media obsidian-media-db-plugin:create api=RAWGAPI id=<id>

# preview an update of the games not refreshed in the last 90 days
obsidian vault=Media obsidian-media-db-plugin:bulk type=game older-than=90 dry-run

# refresh only the ratings of the movies in a folder
obsidian vault=Media obsidian-media-db-plugin:bulk type=movie folder="Media DB/movies" mode=fields fields=onlineRating
```

Media types are written as in the `type` property, and `manga` also works for `comicManga`. With `ids`, `import-missing` ignores `status` and `expansions`.

### Settings

**General**

| Setting                         | Default           | What it does                                                                                                                                                                                        |
| ------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SFW filter                      | On                | Hides adult results in the APIs that can filter them                                                                                                                                                |
| Resolve {{ tags }} in templates | On                | Has no effect at the moment: tags are always resolved                                                                                                                                               |
| Date format                     | `L`               | Format of the dates in the properties, in [Moment.js syntax](https://momentjs.com/docs/#/displaying/format/), such as `YYYY-MM-DD`. `L` is the short format of your language                        |
| Open note in new tab            | On                | When off, a new note opens in the current tab                                                                                                                                                       |
| Use default front matter        | On                | When off, new notes get only `id`, `type`, `dataSource`, `lastUpdate` and the properties of the template, and the property mappings are hidden. Updating with `merge` still adds the API properties |
| Enable Templater integration    | Off               | Runs Templater on new notes, see [Templates](#templates)                                                                                                                                            |
| Download images                 | Off               | Saves the cover in the vault and links to it in `image`, instead of keeping the web address                                                                                                         |
| Image folder                    | `Media DB/images` | Where the images go, named like `movie_The Perfect Storm (2000).jpg`                                                                                                                                |

**Other sections**

| Section            | What it holds                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| APIs               | Turns each API on or off. One that is off disappears from the searches, but its notes can still be updated  |
| BoardGameGeek sync | Your BoardGameGeek username                                                                                 |
| Time to beat       | Turns the lookup on IGDB on or off (on by default). It costs up to 5 more requests per game                 |
| Rate limits        | Requests per second and burst of each service. Empty means the default in the [APIs](#apis) table           |
| API Keys           | The key or token of each API                                                                                |
| One per media type | Import folder, template, file name template and, when several APIs serve the type, which ones to use for it |
| Property mappings  | See [Property mappings](#property-mappings)                                                                 |

Default folders:

| Media type         | Folder                |
| ------------------ | --------------------- |
| Board games        | `Media DB/boardgames` |
| Books              | `Media DB/books`      |
| Comics, manga      | `Media DB/comics`     |
| Games              | `Media DB/games`      |
| Movies             | `Media DB/movies`     |
| Music releases     | `Media DB/music`      |
| Series and seasons | `Media DB/series`     |

### Reports and generated notes

The plugin writes these notes in the root of the vault. Apart from the backlog, each run writes a new one, and you can delete them freely.

| Note                                                           | Written by                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------ |
| `MDB - bulk update <date>`, `MDB - bulk update preview <date>` | `Bulk update notes`, or `bulk report`                              |
| `MDB - bgg sync <date>`, `MDB - bgg sync preview <date>`       | The BoardGameGeek sync and its preview, or `sync report`           |
| `MDB - bgg import <date>`, `MDB - bgg import preview <date>`   | `Import missing BoardGameGeek games`, or `import-missing report`   |
| `MDB - bulk import error report <date>`                        | The folder import, only when something failed or was skipped       |
| `MDB - import <date>`, `MDB - import preview <date>`           | `import report` on the command line                                |
| `MDB - game backlog`                                           | `Show game backlog hours`, or `backlog report`. Refreshed in place |

### Development

| Command             | What it does                                               |
| ------------------- | ---------------------------------------------------------- |
| `bun run dev`       | Builds into the example vault and rebuilds on every change |
| `bun run build`     | Production build into `dist/`                              |
| `bun run test`      | Runs the tests                                             |
| `bun run check`     | Formatting, types, lint and tests                          |
| `bun run check:fix` | The same, fixing formatting and lint where possible        |

What is planned is in [docs/BACKLOG.md](docs/BACKLOG.md).

### Credits

- [Moritz Jung](https://www.moritzjung.dev) and the contributors of the [original plugin](https://github.com/mProjectsCode/obsidian-media-db-plugin)
- [obsidian-book-search-plugin](https://github.com/anpigon/obsidian-book-search-plugin), which inspired it
