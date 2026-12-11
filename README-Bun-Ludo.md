# Bun Ludo

A complete Ludo game for **2 to 8 players** that runs from **one JavaScript file** on [Bun](https://bun.sh). Start it and it opens in your browser. Play the computer, play friends on the same screen, or play over your Wi-Fi or the internet. It has no npm packages, no build step and no account.

The server, the Ludo engine, the AI, the web page and even the QR-code generator are all in `Bun-Ludo.js`.

---

## Features

**Game modes**
* **vs Computer:** 2 to 8 players, with the rest of the seats filled by bots at three levels (Casual, Smart, Master) and your choice of colour.
* **Pass & Play (local):** 2 to 8 seats on one screen. Each seat can be a **Human**, an **AI Bot** or **Off**, and you can name every seat.
* **Online / LAN multiplayer:** make a party, share the link or scan the QR code, and friends join from their own devices. The host can fill any empty seats with bots and start. Extra people can watch as spectators, and a spectator can take an empty seat.

**Boards and players**
* **2 to 4 players:** the classic 15×15 cross board.
* **5 to 8 players:** a radial star board with 5, 6, 7 or 8 arms. Every arm adds 13 squares to the track.
* **8 colours:** Red, Green, Yellow, Blue, Purple, Orange, Cyan and Pink.
* **Team battles:** 2v2 (4 players), 3v3 (6 players) and 4v4 (8 players). Seats alternate between Team A and Team B. A player who has finished can move their teammates' tokens, so they are never left waiting.

**Variants**

| Variant | Tokens needed Home | How it plays |
|---|---|---|
| **Classic** | 4 | Roll a `6` to bring a token out. Standard rules |
| **Quick** | 2 | Each player starts with 1 token already deployed and only needs 2 home |
| **Master (Kill-to-Home)** | 4 | A token must **capture at least once** before it can enter the home column. Until then it keeps circling the board |
| **Chaos** | 4 | Each player starts with 2 tokens out, and a token can be deployed with a `1` **or** a `6` |

**Rule options**
* **Safe Stars:** (on by default) start squares and star squares cannot be captured on.
* **Safe Pairs (Shield):** two tokens of the same colour on one square cannot be captured, and landing on them does not capture.
* **Capture Bonus Roll:** (on by default) capturing a token gives you another roll.
* **Deploy on 1 or 6:** lets you bring a token out with a `1` as well as a `6`. Chaos always uses this.
* **1× Lucky Re-Roll:** each player may re-roll once per game.
* **Full Podium:** the game keeps going until all but one player has finished, so you get a full ranking instead of just a winner.
* **Turn timer (online games):** Off, 15, 30 or 45 seconds. If your time runs out, the server rolls for you and moves a token with the Smart AI.

**Rules the engine enforces**
* A `6`, reaching Home, or (with Capture Bonus) a capture gives you **another roll**.
* **Three 6s in a row forfeits your turn.**
* A token needs an exact roll to land on the final Home square. Longer rolls are not allowed.
* If you have no legal move, your turn is skipped (or you may re-roll if you still have your Lucky Re-Roll).
* **The server rolls the dice** using a cryptographic random number generator, and **validates every move** before accepting it, so a modified browser cannot cheat.
* Victory by team, by first finisher or by full podium, with live standings (finished tokens, captures, sixes rolled).

**Interface**
* Works in any modern browser, including phones and tablets.
* Three board themes (Classic Crisp White, Warm Tournament Wood, Midnight Dark), sound effects (dice, hop, capture, win) and an optional **Auto-Move** when only one token can move.
* Press `Space` to roll the dice.
* A move log, per-player stats, a game-over screen with standings, and an in-game chat with live connection and ping indicators.
* Your display name and settings are remembered in your browser.

**Connecting players**
* **LAN:** the server lists your local network addresses, and the page shows a QR code for the one you pick.
* **Internet:** one click on **Online Link** runs a chain of connection methods (a direct connection first, then free tunnels) and gives you a public link. No sign-in is needed. See [Going online](#going-online-and-what-it-exposes) for what this means.
* **Your own address:** use `--public-url` (or the **Custom / Immutable Public URL** button in the game) if you already have a domain or tunnel, or `--tunnel-token` for a permanent Cloudflare tunnel.
* **PIN protection:** every online party gets a 4-digit PIN that only the host sees. The host tells friends the PIN. Five wrong guesses lock that player out for 15 seconds.
* **Public or private rooms:** public rooms appear in an **Open Rooms** list for other players on your server. Private rooms are only reachable by code or link.

## The computer opponent

Each bot picks a token by **scoring every legal move**, then playing the highest score. A move is worth more when it:

* sends a token **Home** or into the **home column**
* **deploys** a new token
* **captures** an opponent (more points for capturing one that has travelled further)
* lands on a **safe square**, or forms a **safe pair** when that rule is on
* moves a token **out of danger**: the bot looks at how many opponent tokens are 1 to 6 squares behind a token before and after the move
* simply makes more progress around the board

In team games the bots never capture their own teammates.

| Level | How it plays |
|---|---|
| **Casual** | 45% of the time it plays a random legal move, and it does not look at threats |
| **Smart** | Uses the full scoring, with a small random wobble so it isn't perfectly predictable |
| **Master** | Uses the full scoring with no randomness |

If a bot has only one legal move, it plays it immediately. Bots pause briefly before rolling and moving so you can follow what is happening.

It is a hobby AI, not a perfect player. Ludo is also a dice game, so even Master can lose to a lucky streak.

---

## Quick start

### Run the script with Bun

1. Install [Bun](https://bun.sh).

   ```bash
   # macOS / Linux
   curl -fsSL https://bun.sh/install | bash

   # Windows (PowerShell)
   powershell -c "irm bun.sh/install.ps1 | iex"
   ```

2. Download `Bun-Ludo.js` (or clone the repository).
3. Run it:

```bash
bun run Bun-Ludo.js
```

Your browser opens at `http://localhost:3001`.

```bash
git clone https://github.com/aliplayz24-arch/Bun-ludo.git
cd Bun-ludo
bun run Bun-Ludo.js
```

There is no `npm install` step. The script only uses Bun and Node's built-in modules.

### Run it as a single program

If you want to share the game with someone who does not have Bun, you can compile it into one executable. See [Building your own executable](#building-your-own-executable).

---

## Command-line options

| Option | What it does |
|---|---|
| `--port 8080` or `--port=8080` | Use this port. Default is `3001`. If you don't pass `--port` and the port is busy, the next 10 ports are tried. With `--port`, only that one is tried. |
| `--no-open` | Don't open the browser automatically. |
| `--lan-only` | Don't start the internet connection. Only your local network can connect. |
| `--public-url https://ludo.example.com` | You already have a public address, so use it instead of starting a tunnel. |
| `--tunnel-token <token>` | Run a named (permanent) Cloudflare tunnel with your token. Use it together with `--public-url`. |

Environment variables:

| Variable | Same as |
|---|---|
| `PORT` | Default port |
| `PUBLIC_URL` | `--public-url` |
| `CLOUDFLARE_TUNNEL_TOKEN` | `--tunnel-token` |

```bash
bun run Bun-Ludo.js --port 8080 --lan-only --no-open
```

## How to play

**Against the computer.** Choose **vs Computer**, then pick the number of players (or a team mode), your colour, the bot level and the variant. Tick any rule options you want and start. Click **🎲 Roll Dice** (or press `Space`), then click the token you want to move. If only one token can move, you can turn on **Auto-Move** in settings.

**Two or more players on one screen.** Choose **Pass & Play**, set each seat to **Human**, **AI Bot** or **Off**, give them names, and start. Everyone takes turns on the same device.

**With friends online.**
1. Choose the host tab, set the player count, variant, turn timer and rule options, and click **Create Party + Join Link**. You get a 4-letter room code and a 4-digit PIN.
2. Share the link or show the QR code. Use a **LAN** route if you are on the same Wi-Fi, or click **Online Link** for friends elsewhere.
3. Your friends open the link (or enter the room code on the **Join** tab), type the PIN you show on screen, and automatically take the next free seat.
4. When everyone has joined, the game starts. If you don't have enough friends, use **Start Now (Fill Empty Seats with AI Bots)** to fill the empty seats with bots.
5. Anyone else who joins can watch, and can take an empty seat if one is free.

**Controls**

| Action | How |
|---|---|
| Roll the dice | **🎲 Roll Dice** button or the `Space` key |
| Move a token | Click the token you want to move (legal tokens are highlighted) |
| Re-roll | **🍀 Re-Roll** button (only with 1× Lucky Re-Roll, once per game) |
| Skip when you can't move | The turn is passed for you. If you still have a re-roll, you can use **🍀 Re-Roll** or **⏭ Pass Turn** |
| Undo | **↶ Undo** (computer and Pass & Play games only) |
| Rematch | Offered when a game ends. In online games, every human player must agree |
| Settings | **⚙** button: theme, sound, auto-move |

## Going online, and what it exposes

When you click **Online Link**, or start the program without `--lan-only`, the game tries several ways to make itself reachable from the internet. It stops at the first one that works. Please read this part before you leave it running.

**The order it tries**

1. **Direct connection.** It asks a STUN server for your public IP address and, in parallel, asks your router to open the port using UPnP. If the game can then be reached at `http://<your-public-ip>:<port>`, it uses that. This has the lowest latency, but the link is plain HTTP.
2. **Cloudflare tunnel.** With `--tunnel-token`, it runs your permanent tunnel. Without one, it starts a free Cloudflare Quick Tunnel (`trycloudflare.com`), trying HTTP/2 and then QUIC.
3. **Localtunnel through `bunx`.** It runs `localtunnel`, which gives a `loca.lt` link. Visitors may be asked for a tunnel password, and the game shows the one to enter.
4. **SSH tunnels.** If an `ssh` client is available, it tries Serveo and Pinggy.

If all of them fail, the game tells you and you can retry, use your LAN address, or use `--public-url`.

**What you should know**

* **STUN lookups.** To find your public address, the game sends a small UDP request to `stun.cloudflare.com` and `stun.l.google.com`.
* **UPnP changes your router.** If your router supports UPnP, the game asks it to forward the port, for 1 hour. The mapping is not removed when you quit, but it expires on its own. If you would rather not do this, run with `--lan-only`.
* **First run may download a helper.** Cloudflare tunnels use a program called `cloudflared`. If it isn't installed, it is downloaded once from Cloudflare's official GitHub releases into `~/.bun-ludo/bin`. If you already have `cloudflared` on your `PATH`, that copy is used. The game checks that the downloaded file is a working `cloudflared`, but it is the "latest" release and is **not verified against a published checksum**.
* **`bunx` downloads a package.** The localtunnel fallback runs `bunx --yes localtunnel`, which fetches that package from npm.
* **SSH tunnels skip host-key checks.** The Serveo and Pinggy fallbacks run `ssh` with host-key checking turned off so they work without prompts. Only use these on networks and with services you are comfortable trusting.
* **The whole server becomes reachable.** Anyone who has the public link can open the game page. Only online parties are PIN-protected. Computer and Pass & Play games are not. Share the link only with people you trust, and stop the program when you are done.
* **The server listens on all network interfaces** (`0.0.0.0`) so other devices on your network can connect. On a public or shared Wi-Fi, run with `--lan-only` or use a network you trust. `--lan-only` stops the internet connection but does not stop other devices on the same network from connecting.
* **Nothing is saved on the server.** Games, rooms and chat live in memory and disappear when the program stops. Your browser keeps only your display name, theme, sound and auto-move settings.

## Building your own executable

Bun can turn the script into a single program that runs without Bun installed:

```bash
bun build --compile ./Bun-Ludo.js --outfile bun-ludo
```

For other systems, add `--target`:

```bash
bun build --compile --target=bun-windows-x64   ./Bun-Ludo.js --outfile bun-ludo-windows-x64
bun build --compile --target=bun-darwin-arm64  ./Bun-Ludo.js --outfile bun-ludo-macos-arm64
bun build --compile --target=bun-darwin-x64    ./Bun-Ludo.js --outfile bun-ludo-macos-x64
bun build --compile --target=bun-linux-x64     ./Bun-Ludo.js --outfile bun-ludo-linux-x64
bun build --compile --target=bun-linux-arm64   ./Bun-Ludo.js --outfile bun-ludo-linux-arm64
```

See the [Bun documentation](https://bun.sh/docs/bundler/executables) for the full list of targets. Compiled programs accept the same command-line options as the script. If you are not sure the localtunnel fallback works in a compiled build on a machine without Bun, rely on the other methods, because `bunx` needs Bun itself to be installed.

**Running a compiled program**

* **Windows:** double-click the `.exe` or run it from a terminal. A console window stays open while the game is running. Closing it stops the server. If Windows SmartScreen warns about an unknown publisher, choose **More info → Run anyway**. Programs you build yourself are not code-signed.
* **macOS:** `chmod +x bun-ludo-macos-arm64`, then `./bun-ludo-macos-arm64`. If macOS blocks it, run `xattr -d com.apple.quarantine bun-ludo-macos-arm64`.
* **Linux:** `chmod +x bun-ludo-linux-x64`, then `./bun-ludo-linux-x64`.

## How it is built

Everything lives in `Bun-Ludo.js`, in three parts:

1. **Ludo engine and AI** (`createLudoEngine`). Board geometry for 4 to 8 arms, move generation for all variants, captures, safe squares, teams, standings and the bot's move scoring. The same code runs on the server and is embedded into the browser page, so both sides agree on the rules. The server checks every move again before accepting it.
2. **Web interface** (`HTML_PAGE`). One HTML page with its own CSS and JavaScript, including a built-in QR-code generator, so nothing is loaded from the internet.
3. **Server** (`Bun.serve`). Serves the page and an `/api/info` status endpoint, and communicates through WebSockets with per-message compression and ping/pong latency checks. It manages rooms, dice rolls, turn timers, PINs, chat, the bots' moves and the online connection chain.

Only Bun and Node's built-in modules (`os`, `path`, `fs`, `crypto`, `dns`) are used. Network features rely on Bun's own `Bun.serve`, `Bun.udpSocket` and `Bun.spawn`.

## Troubleshooting

| Problem | What to try |
|---|---|
| The browser doesn't open | Open `http://localhost:3001` yourself (use the port shown in the console), or check that you didn't pass `--no-open`. |
| "Port in use" | Use `--port 8080`, or close the other program. |
| A friend on Wi-Fi can't connect | Make sure you are on the same network, use the LAN address shown in the console, and allow the program through your firewall. |
| Several LAN addresses are shown | Pick the one for your Wi-Fi or Ethernet adapter. Virtual adapters (WSL, Docker, VMware, VirtualBox, Tailscale, ZeroTier) are listed last. |
| "All online checks failed" | Check your internet connection. Some networks block tunnels and UDP. Use the LAN link, try **Retry Online Link**, run with `--lan-only`, or use `--public-url` with your own address. |
| Friends see a "Tunnel Password" page | That is the localtunnel fallback. Give them the password shown next to the link in the game. |
| The Online Link stops working after a while | Free tunnels can drop. Click **↻ Repair / New Link** to get a new one. |
| "Wait 15s" when joining | Five wrong PIN guesses trigger a short lockout. Wait, then enter the PIN shown on the host's screen. |
| The game is waiting and nobody is joining | An online party only starts when every seat is taken. Use **Start Now (Fill Empty Seats with AI Bots)** to fill the empty seats. |
| My turn was played automatically | The host turned on the turn timer. When it runs out, the server rolls and moves for you. |
| I can't move any token | You need a `6` (or a `1` with Deploy on 1 or 6, or in Chaos) to bring a token out, and an exact roll to reach Home. In Master, a token must capture once before entering the home column. |
| Can't undo | Undo is only available in computer and Pass & Play games, and only if there is a move to take back. |
| macOS says the app is damaged or from an unidentified developer (compiled build) | Run `xattr -d com.apple.quarantine <file>`, or right-click → Open. |
| Linux says "No such file or directory" when running a compiled binary that exists | You probably built for the wrong libc or architecture. Rebuild with the right `--target`. |

## Contributing

Bug reports and ideas are welcome. If you find a position where the engine allows an illegal move, gets a rule wrong or a bot behaves badly, please open an issue with the variant, the player count, the options you used and what happened. Ideas that would fit well: more variants, a replay or game-history export, and more board themes.

## License

Bun Ludo is free software, released under the **GNU General Public License**. You can redistribute it and modify it under the terms of the GPL. It is distributed in the hope that it will be useful, but **without any warranty**, without even the implied warranty of merchantability or fitness for a particular purpose.

See the [`LICENSE`](LICENSE) file for the full text.

Copyright © aliplayz24-arch
