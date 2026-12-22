# CS Reborn integration

There is no public protocol documentation. Everything here was observed in Reborn Client **1.0.40** (game build 50) and may change in an update.

## What the Server field is

`Settings > Server` stores `web_base_url`, which defaults to `https://rbrn.cc`. **It is not a game server address**: it is the base of the entire launcher API, including sign-in, friends, chat, cloud, updates and game launch.

| Route called by the client | This platform's response |
|---|---|
| `GET /api/launcher/me` | Session, profile, metrics and news |
| `POST /api/launcher/auth/start` | Starts the code sign-in in the browser |
| `POST /api/launcher/auth/poll/:code` | Completes sign-in and sets the `csr_session` cookie |
| `POST /api/launcher/logout`, `/presence`, `GET /lang/:code` | Handled |
| `/store`, `/community`, `/market`, `/workshop`, `/profiles/:id` | Redirect to platform pages |
| `GET /api/achievements`, `/api/chat/messages/:id` | Empty response: feature not offered |
| `POST /api/launcher/hwid` | Answers `ok` but **discards the identifier unread** |
| `POST /api/launcher/check-steam-ticket`, `/overlay-session`, `/crash-report`, `/screenshot` | 501, body discarded |
| `/api/cloud/*`, `/api/updates/manifest`, `/api/game/manifest` | 501 |

## Two ways to use it

**1. In the browser (recommended).** The player keeps `Server` at `https://rbrn.cc`, uses the site and clicks **Open in Reborn Client**. Nothing changes in their official account.

**2. Inside the launcher.** The player puts the public backend address in `Server` and the launcher tabs show the platform. Limitations:

- Official sign-in, inventory, friends, cloud and updates are unavailable while the address is changed.
- Updates are signed by the official project. This platform cannot and does not try to provide them.
- Launching the game calls `check-steam-ticket` and `overlay-session`. We do not fake those responses, so **expect the game not to open in this mode**. Restore the original address to play.

### Why requests are not forwarded to rbrn.cc

A proxy would route players' sessions, hardware identifiers and Steam tickets through this platform. That is a risk for them and a liability for whoever runs it.

## Connection link

```
csreborn://connect/HOST:PORT
csreborn://connect/HOST:PORT/PASSWORD
```

Verified in the client: the port is required, domains are accepted, `%22` and extra segments are rejected, and the player confirms in a dialog. That is why the platform limits passwords to letters, numbers, `-` and `_`.

**Not verified:** actually joining an independent server. The game uses EasyAntiCheat and `gameservice.dll` contains `rbrn.cc`, so a server may need approval or software from the official project. The installation has no dedicated server executable. Confirm this with the CS Reborn team before opening the platform to the public. This platform does not bypass the anti-cheat or the service's terms.

## Official matches

The official ranked queue, ranks and inventory are controlled by rbrn.cc. The Elo and ranking here are independent.

## Automatic results

A plugin on the game server can send:

```
POST /api/game-server/result
X-Server-Id: 1
X-Timestamp: 1790000000000
X-Signature: hex(HMAC-SHA256(key, timestamp + "." + body))

{"match":12,"scoreA":16,"scoreB":9,"players":[{"nickname":"Player1","kills":20,"deaths":14,"assists":3,"mvps":4}]}
```

The timestamp is in milliseconds and valid for 5 minutes. The key is shown once, when the server is added. **This format belongs to our platform, not to CS Reborn, and the plugin is not included.** Without it, captains report the score and a moderator records it.
