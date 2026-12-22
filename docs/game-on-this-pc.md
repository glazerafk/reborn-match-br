# Game on your PC

For games with friends. The game runs **without anti-cheat** (`-insecure`) and is based on a 2018 version of CS:GO, so share it only with people you trust and turn the tunnel off when you finish.

## Set up once

1. Create a UDP tunnel, for example with playit.gg, to `127.0.0.1:27015`. **Do not open a port on your router.**
2. In **Admin > Servers > Add server**, enter the tunnel address and port and tick **This is the game running on this PC**.

## Play

1. Run `reborn.cmd game` and wait for the map to open.
2. In **Admin > Servers**, click **New game** and choose the mode and map.
3. Send the invite to your friends.
4. Click **End game** when you finish.

## Passwords

- Each friendly or ranked game gets a random 14-character password.
- It is replaced when the game ends, and starting another game disconnects whoever was connected.
- Ranked matches show it only to the ten players and staff.
- If the game is closed, ranked matches wait for it and are cancelled without penalties after 10 minutes.

## How the control works

The backend changes the password and the map through Source RCON (TCP 27015), only on addresses of this computer. The RCON password is random and stays in `.env`. A UDP tunnel does not carry RCON. The game may also listen on a local network or VPN adapter: keep Windows Firewall on and never create a TCP tunnel for this port.
