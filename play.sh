#!/bin/sh
# Tidewrights - start the server and open the game in your browser.
#
#   ./play.sh            start and open one tab (you)
#   ./play.sh 3          open three tabs, each a separate player, to try a table alone
#   ./play.sh --fresh    forget all saved tables first (combine freely: ./play.sh 3 --fresh)
#
# Ctrl+C stops the server. If it is already running, this only opens the tabs.

cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8787}"
TABS=1
FRESH=0
for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=1 ;;
    [1-6]) TABS="$arg" ;;
    *) echo "Usage: ./play.sh [number of test players, 1-6] [--fresh]"; exit 1 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "Node.js is needed to run the game: https://nodejs.org"; exit 1; }

running() { curl -s --max-time 2 "http://localhost:$PORT/" 2>/dev/null | grep -q "Tidewrights"; }
show() {
  if [ -n "$TIDEWRIGHTS_NO_OPEN" ]; then echo "  would open: $1"
  elif command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1
  else echo "  Open this in your browser: $1"; fi
}

SERVER=""
if running; then
  echo "Tidewrights is already running on port $PORT."
  [ "$FRESH" = 1 ] && echo "(--fresh ignored: stop the running server first, then run this again.)"
else
  if [ ! -f node_modules/ws/package.json ]; then
    npm ci --omit=dev --ignore-scripts || exit 1
  fi
  [ "$FRESH" = 1 ] && rm -f data/save.json && echo "Starting with no saved tables."
  PORT="$PORT" node server.js &
  SERVER=$!
  trap 'kill "$SERVER" 2>/dev/null; exit 0' INT TERM
  i=0
  until running; do
    i=$((i + 1))
    if [ "$i" -gt 50 ] || ! kill -0 "$SERVER" 2>/dev/null; then echo "The server did not start."; exit 1; fi
    sleep 0.2
  done
fi

if [ "$TABS" = 1 ]; then
  show "http://localhost:$PORT/"
else
  # One new table for all the tabs.
  CODE=$(curl -s --max-time 5 -H 'Content-Type: application/json' -d '{"type":"create","token":"play-sh-launcher"}' "http://localhost:$PORT/api" | sed -n 's/.*"code":"\([A-Z0-9]*\)".*/\1/p')
  [ -n "$CODE" ] || { echo "Could not open a new table."; exit 1; }
  echo "Opening $TABS tabs at table $CODE. Each one is a different player; the first to join is the host."
  n=1
  while [ "$n" -le "$TABS" ]; do
    # Alternate between two names for this computer so the browser's per-site
    # connection limit is never hit, even with six tabs.
    if [ $((n % 2)) = 1 ]; then host=localhost; else host=127.0.0.1; fi
    show "http://$host:$PORT/?t=$CODE&p=$n"
    n=$((n + 1))
    sleep 0.4
  done
fi

[ -n "$SERVER" ] && wait "$SERVER"
