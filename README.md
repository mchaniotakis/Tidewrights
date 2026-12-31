# Tidewrights

An original hex-tile building and trading game for 2 to 6 friends, played in the
browser on a computer or a phone. One person runs the server; everyone else just
opens a link. No accounts, no installs, no dependencies beyond Node.js.

## Start it

    ./play.sh

This starts the server and opens the game in your browser (on a Mac you can also
double-click `start.command`). Ctrl+C stops it. The terminal prints the
addresses to share with friends.

## Try it on your own

    ./play.sh 3

opens three tabs, each a separate player, so you can play a whole table by
yourself: join in each tab, start the game in the first one, then switch tabs
as the turn moves around. Add `--fresh` to forget the saved table first. You
can also just join once and press "Add a bot" in the lobby.

Without the script: `node server.js`, then open http://localhost:8787. Another
port: `PORT=9000 ./play.sh`.

## Playing with friends over Tailscale

1. Make sure Tailscale is connected on this computer.
2. Start the server and send friends the "Friends on Tailscale" address it prints,
   for example `http://your-machine.your-tailnet.ts.net:8787`.
3. Friends must be able to reach this machine on your tailnet: either they are in
   the same tailnet, or you share this machine with them from the Tailscale admin
   console (Machines, then Share).

If macOS asks whether `node` may accept incoming connections, allow it.

## Good to know

- The first person to join is the host: they add bots, set the options and start.
- The game is saved after every move in `data/save.json`. Stop and restart the
  server whenever you like; everyone reconnects where they left off.
- If a friend drops out, the host can let a bot cover their seat (Menu, then Seats).
  The friend gets back in by opening the link and typing the same name.
- Delete `data/save.json` to wipe the table completely.
- Rules are in the game under Menu, then How to play. Tapping a tile, market,
  building or player card explains it.
- Someone taking too long? Tap their player card (or the Nudge button that shows
  up after 20 seconds) to buzz their phone.
- "Starting hints" in the lobby puts a number on each starting corner: how many
  of the 36 dice rolls pay there. Turn it off for experienced groups.
- Animations can be switched off in the Menu (they follow the phone's
  "reduce motion" setting by default).

## Files

- `server.js` - web server, live updates, saving, bots' turns
- `game/board.js` - random island generator and hex geometry
- `game/engine.js` - all the rules
- `game/bot.js` - the computer players
- `public/` - the page players see (`index.html`, `style.css`, `client.js`)
- `test/simulate.js` - plays hundreds of bot games to check the rules: `npm test`
