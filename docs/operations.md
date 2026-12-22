# Operations

## Backup

`reborn.cmd backup` safely copies the database even while the backend is running, checks its integrity and keeps the 14 most recent files in `database/backups`. Keep a copy outside the PC, in protected storage: the file contains player data.

Daily backup at 5 am, run once from the project folder:

```powershell
$action = New-ScheduledTaskAction -Execute (Get-Command node).Source -Argument 'scripts\backup.js' -WorkingDirectory $PWD.Path
Register-ScheduledTask -TaskName 'Reborn Match BR - backup' -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At 5am)
```

## Restore

1. Run `reborn.cmd stop`.
2. In `database/data`, rename `reborn-match.db` and delete `reborn-match.db-wal` and `reborn-match.db-shm`, if present.
3. Copy the backup to `database/data/reborn-match.db` and run `reborn.cmd start`.

## Staff routine

- **Results:** Admin > Matches. Compare the captains' reports and record the score.
- **Disputes:** correcting recalculates Elo; voiding gives the points back.
- **Impartiality:** moderators and administrators cannot judge matches they played. The owner can, and everything is in Audit.
- **Server password:** change it often, on the server and in the panel. Past players know the previous one.

| Role | Can |
|---|---|
| Moderator | Record results, judge reports and disputes, suspend players |
| Administrator | All of the above, cancel matches, servers, maps, news, Elo, account recovery and audit |
| Owner | All of the above and assign roles |

## Moving to a host

1. Stop the backend and copy the project, `.env` and the database file to the server.
2. Install Node.js 24 or newer, then run `npm ci --omit=dev` and `npm start`.
3. Put an HTTPS proxy with WebSocket support in front (Caddy, Nginx or the same tunnel).
4. Run **Publish site** again with the new address.

The backend is a single process with SQLite, which suits a small community. For several instances, replace `db.js` with a networked database and the connection tracking in `realtime.js` with a shared service.
