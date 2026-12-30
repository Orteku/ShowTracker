<p align="center"><img src="src/renderer/logo.svg" width="120" alt=""></p>

# ShowTracker

**English** · [Español](README.es.md)

A weekly calendar for anime and TV shows, for the desktop (Windows, macOS, Linux).
Paste a link and the app does the rest: titles, cover, score, airing day and time in your time zone, aired episodes and delays.

## What it does

- **Places each show on its airing day.** Every show appears on the weekday its next episode comes out, in your local time. If you'd rather watch it on another day, drag it to another column: it stays there until you set it back to automatic.
- **Episode boxes:**
  - 🟩 watched
  - 🟨 aired but not watched
  - 🟥 delayed: this week's episode didn't come out when expected, or its date moved
  - ⬛ not aired yet

  Click a box to mark everything up to that episode, or use **+ / −**.
- **Two views:** a compact weekly grid with the score on the cover, or a list with a collapsible section per day.
- **Upcoming premieres and Backlog:** shows that haven't started yet go to *Upcoming premieres*, sorted by date, and move to their day when they premiere (with a notification). Finished or paused shows go to *Backlog*. When you watch the last episode, ShowTracker offers to rate the show (1–10) and moves it to *Completed*; shows you stop watching can go to *Dropped*. With a MyAnimeList, AniList or Trakt account connected, the status and score are saved there too.
- **Watch button in each platform's colour:** Crunchyroll, Netflix, Prime Video, HBO Max, Disney+, Stremio, Viki, etc. If you don't set a link, the one from the data source is used, or a search on the platform. `web.stremio.com` links open straight in the Stremio app.
- **Optional accounts:**
  - **MyAnimeList** and **AniList:** watched episodes, status and score sync both ways, and the anime on your “Watching” list are added. Syncing runs on start and on refresh (it can be turned off).
  - **Trakt:** watched episodes, rating and dropped shows, for TV shows.

  Without an account, everything is stored locally.
- **Import a text list** with sections like `-MONDAY-`, `-Backlog-` and lines like `Title ~ Platform`. You can also export and restore JSON backups.
- **Spanish and English**, following the system language or chosen in Settings.

## Links it understands

| You paste | Data from |
|---|---|
| `myanimelist.net/anime/…` or `anilist.co/anime/…` | AniList (schedule, episodes, romaji / English / Japanese titles) + MAL score (Jikan) |
| `imdb.com/title/tt…` or `tvmaze.com/shows/…` | TVmaze (every season, with each episode's date) |
| `mydramalist.com/…` | MyDramaList score and native title + TVmaze schedule |
| LiveChart, AniDB, Anime-Planet, aniSearch, Kitsu, Shikimori | The same anime on AniList (ids matched through [arm.haglund.dev](https://arm.haglund.dev)) |
| TMDB, TheTVDB, Trakt, TV Time, Serializd | The same show on TVmaze (through its IMDb or TheTVDB id) |
| A streaming link (Crunchyroll, Netflix, Prime Video, HBO Max, Disney+, Apple TV…) | Reads the show's title and searches for it; the link becomes its *Watch* button. Stremio links go straight to the show through their IMDb id |
| Any title | Searches AniList and TVmaze and lets you choose |

None of these sources need an API key.

## Usage

Download the installer or the portable version from the Releases page, or run it from source:

```sh
npm install
npm start
```

Shortcuts: `Ctrl+L` or `/` to jump to the add box. `F5` to refresh the data (it also refreshes on its own every 30 minutes).

Data is stored in the app's user folder (`%APPDATA%/ShowTracker` on Windows). The portable version (a .zip: unzip it anywhere and run `ShowTracker.exe`) keeps it in a `ShowTracker-data` folder next to the .exe. Account tokens are encrypted with the system's secure storage.

## Connecting MyAnimeList, AniList and Trakt

Users don't need to configure anything: they press **Connect** in Settings and sign in with their own account.

API keys identify the *app*, not the person. Whoever distributes ShowTracker puts them in a `credentials.json` file at the project root; start from `credentials.example.json`. That file is in `.gitignore`, so it never reaches the repository.

- **MyAnimeList:** create an app at <https://myanimelist.net/apiconfig> of type *other*, with the redirect URL `http://localhost:47615/callback`.
- **AniList:** create a client at <https://anilist.co/settings/developer> with the redirect `http://localhost:47615/anilist`. Only the Client ID is needed (implicit grant).
- **Trakt:** create an app at <https://trakt.tv/oauth/applications>. Only the Client ID is needed: sign-in uses the device code flow with PKCE, without a Client Secret.

If you build the app without `credentials.json`, you can enter your own keys in **Settings → For developers**.

## Building

```sh
npm install
npm run dist
```

This creates the installer (`ShowTracker-Setup-x.y.z.exe`) and the portable version (`ShowTracker-Portable-x.y.z.zip`) in `dist/`. If `credentials.json` exists, it is bundled into the executable.

## Translations

Translations live in `src/locales/`, one JSON file per language. To add one, copy `en.json` to the language code (for example `fr.json`), translate the values and change `_name`. It shows up in the language selector automatically. Missing keys fall back to English.

Values can be plural objects (`{ "one": "…", "other": "…" }`), chosen with the language's plural rules, and use `{placeholders}` that must be kept as they are.

## Data sources

[AniList](https://anilist.co), [Jikan](https://jikan.moe) (unofficial MyAnimeList API), [TVmaze](https://www.tvmaze.com) (CC BY-SA), [MyDramaList](https://mydramalist.com), [MyAnimeList API](https://myanimelist.net/apiconfig/references/api/v2), [Trakt API](https://developer.trakt.tv).

## License

MIT
