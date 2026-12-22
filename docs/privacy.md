# Privacy and risks

No setup guarantees absolute anonymity. This page shows who can see what.

## Your home address

| Path | Who sees your home IP |
|---|---|
| Opening a router port for the backend | **Every visitor. Do not do this.** |
| Tunnel (Cloudflare Tunnel) for the backend | The tunnel company, not visitors |
| Game server on your PC | **Every player who connects. Do not do this.** |
| Rented game server | Players see the provider's IP |

### The game server is the critical point

The client connects straight to the server over UDP, and any player can find its IP with common tools. A domain hides nothing because it points to the same IP. The free Cloudflare tunnel does not carry game traffic. **With the game server at home, your address cannot be kept private.** The solution is to rent a server.

The admin panel rejects local network addresses and asks you to confirm that the address will be visible. It cannot tell on its own that a public IP is your home.

## Other possible leaks

- **GitHub username:** it appears in `username.github.io`. If it contains your name, create an organization with a neutral name.
- **Commits:** they store a name, email and time zone. `reborn.cmd publish` uses your GitHub username, the noreply address and UTC.
- **Your own domain:** the public lookup for a `.com.br` shows the holder. Prefer a registrar with data protection.
- **Owner account:** use a nickname different from your personal profiles.
- **Schedule:** the platform goes offline when your PC does, which reveals your routine. Dedicated hosting solves this.
- **Game crash files:** they may contain data from your PC. Do not publish them.

## Player data

We store nickname, avatar, Elo, matches, reports, disputes and penalties. Passwords and codes use scrypt; sessions are stored as hashes. We do not ask for a name, email or Steam account. IPs stay in memory only, to limit attempts. There are no analytics, external fonts or trackers.

As the operator, you are responsible for player data under Brazil's LGPD. Players can delete their account in Settings; old backups still contain the data until they are replaced.

## Privacy check

`reborn.cmd publish` stops if it finds personal data. To also look for your name or city, without saving them to a file, run this in PowerShell:

```powershell
$env:PRIVATE_TERMS = 'term1,term2'; .\reborn.cmd publish
```
