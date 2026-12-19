#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Install Node.js LTS, then reopen this file."; read -r; exit 1; fi
node server.js
read -rp "Press Enter to close."
