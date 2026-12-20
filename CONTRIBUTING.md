# Contributing to Bingo Night

Thank you for helping improve Bingo Night!

## Guiding Principles

- **Zero npm dependencies:** Keep the app running out of the box with standard Node.js (`>= 18`) and no `npm install` step so student/club hosts can launch it reliably.
- **No external runtime CDN requirements:** Keep fonts, styles, and scripts self-contained in `app.html` and `display.html` so campus/restricted networks don't break the UI.
- **Privacy by default:** Never commit session files (`game-data.json`, `host-link.txt`) or personal information.

## Local Setup & Testing

```bash
git clone https://github.com/niloyrans/bingo-night.git
cd bingo-night
node test.js
```

Run `node server.js` to test manually in your browser (`NO_TUNNEL=1 node server.js` skips starting `cloudflared` locally).

## Submitting a Pull Request

1. Fork the repository and create a branch for your change.
2. Make sure `node test.js` passes cleanly.
3. Add or update tests in `test.js` for new server behavior or bug fixes.
4. Open a pull request describing what changed and why.
