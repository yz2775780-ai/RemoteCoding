#!/bin/zsh
set -e
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null; then echo "Install Node.js and npm first. See docs/installation.md"; read -r; exit 1; fi
npm start || { echo "See docs/installation.md"; read -r; exit 1; }
