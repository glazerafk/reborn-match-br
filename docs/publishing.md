# Publishing

## 1. Send to GitHub

Run `reborn.cmd` and choose **5**. It opens the page to create an empty, private repository and asks for its address. If you already have the repository:

```powershell
.\reborn.cmd publish https://github.com/OWNER/reborn-match-br
```

The script installs Git if needed, looks for personal data, commits with the GitHub noreply address, asks for confirmation and pushes. GitHub opens a sign-in window the first time. Run it again to send updates.

## 2. Put the backend online

```powershell
.\reborn.cmd online
```

It shows a public address where the site already works, without GitHub Pages. The tunnel is an outgoing connection: no router port is opened and visitors do not get your IP. Cloudflare sees your IP and the traffic.

| Option | Cost | Best for |
|---|---|---|
| `reborn.cmd online` | Free, no account | Tests. The address changes every time and has no uptime guarantee |
| `reborn.cmd online reborn-match` | Free; needs a domain on Cloudflare | Continuous use with a fixed address |
| Dedicated hosting | Paid | Best privacy and availability |

For the fixed address, do this once:

```powershell
cloudflared tunnel login
cloudflared tunnel create reborn-match
cloudflared tunnel route dns reborn-match api.yourdomain.com
```

Credentials stay in your user's `.cloudflared` folder. Never copy them into the project.

## 3. GitHub Pages (optional)

It only makes sense with a fixed backend address. On the free plan, Pages requires a **public** repository.

1. **Settings > Pages > Source:** GitHub Actions.
2. **Actions > Publish site > Run workflow** and enter the public backend address.
3. Restart the backend with `reborn.cmd stop` and `reborn.cmd start`.

If the backend address changes, run the workflow again.

## 4. Final check

1. Open the site on a phone, outside your Wi-Fi.
2. Create an account and check that the "No connection" notice goes away.
3. Add the game server and test the link with someone else **before** announcing it.
