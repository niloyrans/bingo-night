Bingo Night for Zoom

1. Setup (once)
Install Node.js LTS from https://nodejs.org.
For an internet player link, install cloudflared once:
  Windows Command Prompt: winget install --id Cloudflare.cloudflared
  Mac with Homebrew: brew install cloudflared
Reopen your terminal or launcher after installation.

2. Starting the game
On Windows double-click start-windows.bat. On Mac open start-mac.command.
Alternatively, open a terminal in this folder and run: node server.js
Keep the game window open and your computer awake (disable sleep for the 1-hour event).

Open the private localhost host URL printed in the window. Share only the
PLAYER LINK ending in trycloudflare.com with your Zoom players. The same
links appear in host-link.txt. Keep the host URL private.

Note for University Wi-Fi:
Test the trycloudflare.com player link from your university Wi-Fi before the
event. Some campus networks block quick tunnels; if yours does, host on
mobile hotspot for the laptop or deploy these files to a standard HTTPS host.

3. Playing
- Players enter only their name to join and receive a unique card.
- Select the winning pattern before calling. It locks after the first call.
- Press Call next number (or Spacebar) and read it on Zoom. Players mark manually.
- BINGO claims are verified by the server and ranked in exact receipt order.
- A valid claim pauses calls. Review the first valid claim and tap twice to confirm
  or reject. Confirming records the winner in the Winners Log (along with any close
  runners-up) and deals fresh cards for the next round.
- New round takes two taps (safety guard against accidental clicks).
- If the game window closes or restarts mid-event, players, cards, the current
  round, and the Winners Log automatically restore from game-data.json. Use
  Reset entire game (two taps) when starting a brand-new event.

4. Zoom number display
On the private host page, click Open number display. In Zoom's Share
Screen picker, choose that Bingo number window.
