## Obsidian Media DB Plugin

A plugin that can query multiple APIs for movies, series, anime, manga, books, comics, games, music, and wiki articles, and import them into your vault.

> [!WARNING]
> Please make sure you are looking at the README on the [release branch](https://github.com/mProjectsCode/obsidian-media-db-plugin/blob/release/README.md).
> The README on the master branch refers to the current in-development version of the plugin.

### Features

#### Search by Title

Search for movies, series, anime, manga, books, comics, games, music releases, or wiki articles by their name across multiple APIs.

#### Search by ID

Allows you to search by an ID that varies from API to API. Concrete information on this feature can be found in the description of the individual APIs.

#### Templates

The plugin allows you to set a template note that gets added to the end of any note created by this plugin.  
The plugin also offers simple template tags, for example `{{ title }}`, which will be replaced by the title of the media being imported.  
Note that template tags are surrounded by two curly braces and spaces. The spaces inside the curly braces are important!

For arrays, there are two special ways of displaying them:

- using `{{ LIST:variable_name }}` will result in:
    ```
      - element 1
      - element 2
      - element 3
      - ...
    ```
- using `{{ ENUM:variable_name }}` will result in:
    ```
      element 1, element 2, element 3, ...
    ```

Available variables that can be used in template tags are any front-matter properties.

I also published my own templates [here](https://github.com/mProjectsCode/obsidian-media-db-templates).

#### Download poster images

The plugin offers a setting to automatically download the poster images for a new media, ensuring offline access. The images are saved as `type_title (year)` e.g. `movie_The Perfect Storm (2000)`, in a user-chosen folder.

#### Metadata field customization

Allows you to rename the metadata fields this plugin generates through mappings. The mappings can be set in the plugin's settings.
The three options for mapping are:

- `default`: Keep the original name
- `remap`: Rename the property
- `remove`: Removes the property entirely

#### Bulk Import

The plugin allows you to import your preexisting media collection and upgrade it to Media DB entries.

##### Prerequisites

The preexisting media notes must be inside a folder in your vault.
For the plugin to be able to query them, they need one metadata field that is used as the title the piece of media is searched by.
This can be achieved by, for example, using a `csv` import plugin to import an existing list from outside of Obsidian.

##### Importing

To start the import process, right-click on the folder and select the `Import folder as Media DB entries` option.
Then specify the API to search, if the current note content and metadata should be appended to the Media DB entry, and the name of the metadata field that contains the title of the piece of media.

Then the plugin will go through every file in the folder and prompt you to select from the search results.

##### Post import

After all files have been imported or the import was canceled, you will find the new entries as well as an error report that contains any errors or skipped/canceled files in the folder specified in the setting of the plugin.

### How to install

**The plugin is now released, so it can be installed directly through Obsidian's plugin installer.**

Alternatively, you can manually download the zip archive from the latest release here on GitHub.  
After downloading, extract the archive into the `.obsidian/plugins` folder in your vault.

The folder structure should look like this:

```
[path to your vault]
|_ .obsidian
   |_ plugins
      |_ obsidian-media-db-plugin
         |_ main.js
         |_ manifest.json
         |_ styles.css
```

### How to use

Once you have installed this plugin, you will find a database icon in the left ribbon.  
When using this or the `Add new Media DB entry` command, a pop-up will open.  
Here, you can enter the title of what you want to search for and then select which APIs to search.

After clicking search, a new pop-up will open, prompting you to select from the search results.  
Now you select the result you want, and the plugin will cast its magic, creating a new note in your vault that contains the metadata of the selected search result.

### Time to beat

Games from RAWG and IGDB can carry the hours it takes to beat them, from the times submitted to IGDB: `ttb_main` (credits only), `ttb_extra` (with some extras) and `ttb_complete` (100%).
This needs an IGDB client id and secret in the settings, also for RAWG games. To get them, register an application in the [Twitch developer console](https://dev.twitch.tv/console).

A RAWG game is matched by its Steam link, or else by the same title and release year. Without a sure match, or when IGDB has no times, the properties are left out, and values already in the note stay. _Bulk update notes_ fills them in for existing notes. The lookup can be turned off in the settings.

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

### Currently supported media types

- movies (including specials)
- series (including OVAs)
- videogames
- boardgames
- music releases
- wiki articles
- books
- manga
- comics

### Currently supported APIs:

| Name                                        | Description                                                                                       | Supported formats                                     | Authentification                                                                                                                                               | Rate limiting                                                                                                                                                                              | SFW filter support |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| [Jikan](https://jikan.moe/)                 | Jikan is an API that uses [My Anime List](https://myanimelist.net) and offers metadata for anime. | series, movies, specials, OVAs, manga, manwha, novels | No                                                                                                                                                             | 60 per minute and 3 per second                                                                                                                                                             | Yes                |
| [OMDb](https://www.omdbapi.com/)            | OMDb is an API that offers metadata for movies, series, and games.                                | series, movies, games                                 | Yes, you can get a free key here [here](https://www.omdbapi.com/apikey.aspx)                                                                                   | 1000 per day                                                                                                                                                                               | No                 |
| [MusicBrainz](https://musicbrainz.org/)     | MusicBrainz is an API that offers information about music releases.                               | music releases                                        | No                                                                                                                                                             | 50 per second                                                                                                                                                                              | No                 |
| [Steam](https://store.steampowered.com/)    | The Steam API offers information on all Steam games.                                              | games                                                 | No                                                                                                                                                             | 10000 per day                                                                                                                                                                              | No                 |
| [Open Library](https://openlibrary.org)     | The OpenLibrary API offers metadata for books                                                     | books                                                 | No                                                                                                                                                             | Cover access is rate-limited when not using CoverID or OLID by max 100 requests/IP every 5 minutes. This plugin uses OLID, so there shouldn't be a rate limit.                             | No                 |
| [Boardgame Geek](https://boardgamegeek.com) | The Boardgame Geek API offers metadata for boardgames                                             | boardgames                                            | Yes, by making an account [here](https://boardgamegeek.com/join/) and then [requesting an application token](https://boardgamegeek.com/applications)           | Exact usage limits are still undetermined                                                                                                                                                  | No                 |
| Comic Vine                                  | The Comic Vine API offers metadata for comic books                                                | comicbooks                                            | Yes, by making an account [here](https://comicvine.gamespot.com/login-signup/) and going to the [api section](https://comicvine.gamespot.com/api/) of the site | 200 requests per resource, per hour. There is also a velocity detection to prevent malicious use. If too many requests are made per second, you may receive temporary blocks to resources. | No                 |

#### Notes

- [Jikan](https://jikan.moe/)
    - sometimes the api is very slow; this is normal
    - you need to use the title the anime has on [My Anime List](https://myanimelist.net), which is in most cases the Japanese title
        - e.g. instead of "Demon Slayer" you have to search "Kimetsu no Yaiba"

#### Search by ID

- [Jikan](https://jikan.moe/)
    - the ID you need is the ID of the anime on [My Anime List](https://myanimelist.net)
    - you can find this ID in the URL
        - e.g. for "Beyond the Boundary" the URL looks like this `https://myanimelist.net/anime/18153/Kyoukai_no_Kanata` so the ID is `18153`
- [Jikan Manga](https://jikan.moe/)
    - the ID you need is the ID of the manga on [My Anime List](https://myanimelist.net)
    - you can find this ID in the URL
        - e.g. for "All You Need Is Kill" the URL looks like this `https://myanimelist.net/manga/62887/All_You_Need_Is_Kill` so the ID is `62887`
- [OMDb](https://www.omdbapi.com/)
    - the ID you need is the ID of the movie or show on [IMDb](https://www.imdb.com)
    - you can find this ID in the URL
        - e.g. for "Rogue One" the URL looks like this `https://www.imdb.com/title/tt3748528/` so the ID is `tt3748528`
- [MusicBrainz](https://musicbrainz.org/)
    - the id of a release is not easily accessible; you are better off just searching by title
    - the search is generally for albums but you can have a more granular search like so:
        - search for albums by a specific `artist:"Lady Gaga" AND primarytype:"album"`
        - search for a specific album by a specific artist `artist:"Lady Gaga" AND primarytype:"album" AND releasegroup:"The Fame"`
        - search for a specific entry (song or album) by a specific `artist:"Lady Gaga" AND releasegroup:"Poker face"`

- [Open Library](https://openlibrary.org)
    - The ID can either be the "/work/" ID, the "/book/" ID, or the "/isbn/" ID it needs to start with `/works/`. You can find this ID in the URL
        - e.g. for "Fantastic Mr. Fox" the "/works/" URL looks like this `https://openlibrary.org/works/OL45804W` so the ID is `/works/OL45804W`
            - This URL is located near the top of the page above the title, see `An edition of Fantastic Mr Fox (1970) `
        - For a specific edition of "Fantastic Mr. Fox" the "/books/" URL looks like this `https://openlibrary.org/books/OL3567303M/` so the ID is `/books/OL3567303M`
            - This URL is located in the editions section`
- [Comic Vine](https://www.comicvine.gamespot.com)
    - you can find this ID in the URL
        - e.g. for "Boule & Bill" the URL looks like this `https://comicvine.gamespot.com/boule-bill/4050-70187/` so the ID is `4050-70187`
        - Please note that only volumes can be added, not separate issues.

### Problems, unexpected behavior, or improvement suggestions?

You are more than welcome to open an issue on [GitHub](https://github.com/mProjectsCode/obsidian-media-db-plugin/issues).

### Contributions

Thank you for wanting to contribute to this project.

Contributions are always welcome. If you have an idea, feel free to open a feature request under the issue tab or even create a pull request.

### Credits

Credits go to:

- https://github.com/anpigon/obsidian-book-search-plugin for some inspiration and the idea to make this plugin
