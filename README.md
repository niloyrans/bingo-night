# Bingo Night for Zoom

A lightweight, zero-dependency Bingo web app built for Zoom events. Every `BINGO!` press is verified and timestamped by the server in exact receipt order so there is never confusion over who called Bingo first on Zoom.

## Features

- **Zero npm dependencies** — runs on built-in Node.js (`>= 18`).
- **Exact tie-breaker ordering** — server timestamps and ranks valid `BINGO!` claims (`#1`, `#2`, and millisecond gaps).
- **Server-verified cards** — unique cards per player, multiple winning patterns (Row/Column, Normal, Blackout, H, T, C, L, X, Four Corners, Outside Frame), and uncalled-mark detection.
- **Zoom Number Display** — dedicated `/display` window for clean Zoom screen sharing without leaking host controls.
- **Winners Log & Crash Recovery** — tracks round winners + runners-up and restores active rounds from `game-data.json` if the server restarts.
- **Built-in public tunnel** — automatically spawns a `trycloudflare.com` link if `cloudflared` is installed.

## Prerequisites

1. **Node.js LTS (v18 or newer)** from [nodejs.org](https://nodejs.org/)
2. **cloudflared** (optional, for an instant public internet link for remote Zoom players):
   - **Windows:** `winget install --id Cloudflare.cloudflared`
   - **Mac:** `brew install cloudflared`

## Quick Start

1. Download or clone this repository.
2. Start the server:
   - **Windows:** double-click `start-windows.bat`
   - **Mac:** open `start-mac.command`
   - **Terminal:** `node server.js`
3. Open the private **Host page** URL printed in your terminal (`http://localhost:3000/host?key=...`).
4. Share only the **Player link** (`https://....trycloudflare.com`) in your Zoom chat.
5. Click **Open number display** on the host page and screen-share that window in Zoom.

> Keep `host-link.txt` and `game-data.json` private — they contain your host key and current session state (both are excluded in `.gitignore`).

## Environment Variables (Optional)

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Local HTTP port |
| `MAX_PLAYERS` | `100` | Maximum concurrent players |
| `HOST_KEY` | Random hex | Custom private host key |
| `JOIN_CODE` | Random 4-digit | Custom 4-digit player join code |
| `NO_TUNNEL` | Unset | Set to `1` to disable `cloudflared` |
| `CLOUDFLARED` | `cloudflared` | Path to `cloudflared` binary |

## Running Tests

```bash
node test.js
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and local setup.

## License

Released under the [MIT License](LICENSE).
