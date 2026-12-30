<p align="center"><img src="src/renderer/logo.svg" width="120" alt=""></p>

# ShowTracker

[English](README.md) · **Español**

Calendario semanal de anime y series para escritorio (Windows, macOS, Linux).
Pegas un enlace y la app se encarga del resto: títulos, carátula, nota, día y hora de emisión en tu zona horaria, episodios emitidos y retrasos.

## Qué hace

- **Se coloca sola en el día de emisión.** Cada serie aparece en el día de la semana en que sale su próximo episodio, según tu hora local. Si prefieres verla otro día, arrástrala a otra columna: ese día se queda fijo hasta que vuelvas a ponerla en automático.
- **Casillas de episodios:**
  - 🟩 vistos
  - 🟨 emitidos pero sin ver
  - 🟥 retrasados: el episodio de esta semana no salió cuando tocaba o su fecha se ha movido
  - ⬛ por emitir

  Haz clic en una casilla para marcar hasta ese episodio, o usa **+ / −**.
- **Dos vistas:** cuadrícula semanal compacta, con la nota en la esquina de la carátula, o lista con cada día desplegable.
- **Próximos estrenos y Pendientes:** las series que aún no han empezado van a *Próximos estrenos*, ordenadas por fecha. Las terminadas o en pausa van a *Pendientes*. Al ver el último episodio, ShowTracker te ofrece puntuar la serie (del 1 al 10) y la pasa a *Completadas*; las que dejas de ver pueden ir a *Abandonadas*. Con una cuenta de MyAnimeList, AniList o Trakt conectada, el estado y la puntuación se guardan también allí.
- **Botón Ver con el color de cada plataforma:** Crunchyroll, Netflix, Prime Video, HBO Max, Disney+, Stremio, Viki, etc. Si no pones un enlace, se usa el que da la fuente de datos, o una búsqueda en la plataforma. Los enlaces de `web.stremio.com` se abren directamente en la app de Stremio.
- **Cuentas opcionales:**
  - **MyAnimeList** y **AniList:** los episodios vistos, el estado y la puntuación se sincronizan en los dos sentidos, y se añaden los animes de tu lista «Viendo». La sincronización se hace al abrir y al actualizar (se puede desactivar).
  - **Trakt:** episodios vistos, puntuación y series abandonadas, para series.

  Sin cuenta, todo se guarda en local.
- **Importar una lista de texto** con secciones `-LUNES-`, `-Pendientes-`, `Título ~ Plataforma`, etc. Además puedes exportar y restaurar copias en JSON.

## Enlaces que entiende

| Pegas | Datos de |
|---|---|
| `myanimelist.net/anime/…` o `anilist.co/anime/…` | AniList (emisión, episodios, títulos romaji / inglés / japonés) + nota de MAL (Jikan) |
| `imdb.com/title/tt…` o `tvmaze.com/shows/…` | TVmaze (todas las temporadas, con la fecha de cada episodio) |
| `mydramalist.com/…` | Nota y título nativo de MyDramaList + emisión de TVmaze |
| LiveChart, AniDB, Anime-Planet, aniSearch, Kitsu, Shikimori | El mismo anime en AniList (los ids se cruzan con [arm.haglund.dev](https://arm.haglund.dev)) |
| TMDB, TheTVDB, Trakt, TV Time, Serializd | La misma serie en TVmaze (a través de su id de IMDb o TheTVDB) |
| Un enlace de una plataforma (Crunchyroll, Netflix, Prime Video, HBO Max, Disney+, Apple TV…) | Lee el título de la serie y la busca; el enlace queda como su botón *Ver*. Los de Stremio van directos a la serie por su id de IMDb |
| Un título cualquiera | Busca en AniList y TVmaze y te deja elegir |

Ninguna de estas fuentes necesita clave de API.

## Uso

```sh
npm install
npm start
```

Atajos: `Ctrl+L` o `/` para ir a la caja de añadir. `F5` para actualizar los datos (también se actualizan solos cada 30 minutos).

Los datos se guardan en la carpeta de usuario de la app (`%APPDATA%/ShowTracker` en Windows). Los tokens de las cuentas se guardan cifrados con el almacén del sistema.

## Conectar MyAnimeList, AniList y Trakt

Los usuarios no tienen que configurar nada: pulsan **Conectar** en Ajustes y entran con su propia cuenta.

Las claves de API identifican a la *app*, no a la persona, y las pone quien distribuye ShowTracker en un `credentials.json` en la raíz del proyecto. Puedes partir de `credentials.example.json`. Ese archivo está en `.gitignore`, así que no se sube al repositorio.

- **MyAnimeList:** crea una app en <https://myanimelist.net/apiconfig> de tipo *other*, con la redirección `http://localhost:47615/callback`.
- **AniList:** crea un cliente en <https://anilist.co/settings/developer> con la redirección `http://localhost:47615/anilist`. Solo hace falta el Client ID (implicit grant).
- **Trakt:** crea una app en <https://trakt.tv/oauth/applications>. Solo hace falta el Client ID: la conexión usa código de dispositivo con PKCE, sin Client Secret.

Si compilas la app sin `credentials.json`, puedes poner tus propias claves en **Ajustes → Para desarrolladores**.

## Compilar

```
npm install
npm run dist
```

Crea en `dist/` el instalador (`ShowTracker-Setup-x.y.z.exe`) y la versión portable (`ShowTracker-Portable-x.y.z.zip`). Si existe `credentials.json`, se incluye dentro del ejecutable. La versión portable se descomprime donde quieras y se abre con `ShowTracker.exe`; guarda sus datos en una carpeta `ShowTracker-data` junto al .exe.

## Idiomas

La app está en español e inglés, y usa el idioma del sistema salvo que elijas otro en **Ajustes → Idioma**. Las traducciones están en `src/locales/`, un archivo JSON por idioma. Para añadir uno, copia `en.json` con el código del idioma (por ejemplo `fr.json`), traduce los valores y cambia `_name`. Aparecerá solo en el selector. Las claves que falten se muestran en inglés.

## Fuentes de datos

[AniList](https://anilist.co), [Jikan](https://jikan.moe) (MyAnimeList no oficial), [TVmaze](https://www.tvmaze.com) (CC BY-SA), [MyDramaList](https://mydramalist.com), [MyAnimeList API](https://myanimelist.net/apiconfig/references/api/v2), [Trakt API](https://developer.trakt.tv).

## Licencia

MIT
