# Reborn Match SA

Competitive 5v5 matchmaking for the South American CS Reborn community: Elo queue, ready check, map vote, results, ranking, reports, disputes and administration.

Independent community project, not affiliated with CS Reborn or Valve.

## Quick start (Windows)

Double-click **`reborn.cmd`** and choose **1**. It installs what is missing, starts the backend and opens the site.

The same script does everything else:

| Command | What it does |
|---|---|
| `reborn.cmd start` | Installs, starts and opens `http://127.0.0.1:8787` |
| `reborn.cmd stop` / `status` | Stops the backend / shows its state |
| `reborn.cmd owner NICKNAME` | Makes an existing account the owner |
| `reborn.cmd online` | Puts the site on the internet through Cloudflare |
| `reborn.cmd publish REPO_URL` | Checks for personal data and sends the project to GitHub |
| `reborn.cmd game` | Opens the game on this PC as a server for friends, with one-time passwords |
| `reborn.cmd demo` | Playable demo with 9 bots; you join as the 10th player |
| `reborn.cmd test` | Automated tests, 10-player simulation and privacy check |
| `reborn.cmd backup` | Verified database backup |

In PowerShell, type `.\reborn.cmd`. First use: create your account on the site, run `owner`, then add a game server in **Admin > Servers**.

## How it works

```
Player ── GitHub Pages (site) ── HTTPS/WSS ── tunnel ── 127.0.0.1:8787 (Node + SQLite on Windows)
       └─ csreborn://connect/HOST:PORT/PASSWORD ── Reborn Client ── rented game server
```

| Part | Status |
|---|---|
| Accounts, queue, ready check, balancing, voting, Elo, ranking, history, reports, disputes, roles, real time | Implemented and covered by tests |
| `csreborn://connect` link | Syntax confirmed in Reborn Client 1.0.40, up to the connection dialog |
| Site inside the launcher (`Server` field) | Sign-in tested with the script from client 1.0.40; not tested in the real app |
| Automatic results from the game server | Route ready and tested; needs a plugin, which is not included |
| Game on your PC with a new password for every game | Implemented. Covered by tests with a simulated game server; no anti-cheat, for friends only |
| Dedicated game server | Not included. You need one that accepts CS Reborn players |

Read [the CS Reborn integration](docs/cs-reborn-integration.md) and [privacy](docs/privacy.md) **before publishing**.

## Settings

`reborn.cmd` creates `.env` from [.env.example](.env.example), where each variable is explained. Restart the backend after changing it.

## Structure

```
reborn.cmd     the only script you need to run
frontend/      static site, no build step
backend/src/   API, real time, queue, results and permissions
integration/   routes used by Reborn Client
database/      migrations (data and backups stay out of Git)
tests/         tests and simulation
scripts/       internal steps called by reborn.cmd
docs/          integration, publishing, privacy and operations
```

## Documentation

- [CS Reborn integration](docs/cs-reborn-integration.md)
- [Game on your PC](docs/game-on-this-pc.md)
- [Publishing: GitHub, Pages and tunnel](docs/publishing.md)
- [Privacy and risks](docs/privacy.md)
- [Operations, backup and migration](docs/operations.md)

Code under the [MIT](LICENSE) license. Barlow font under [SIL OFL 1.1](frontend/assets/fonts/LICENSE-Barlow-OFL.txt).
