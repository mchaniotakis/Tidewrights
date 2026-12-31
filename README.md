# Tidewrights

An original hex-tile building and trading game for 2 to 6 friends, played in the
browser on a computer or a phone. Run it on your own computer or host it online;
either way friends just open a link. No accounts, no installs, no dependencies
beyond Node.js.

## How a game starts

1. Open the game and press **Start a new table**. The table gets a six-character
   code, for example `KELP42`.
2. Invite friends from the lobby: **Copy link**, **Share** (the phone's share
   sheet), or **QR code** for a friend sitting next to you. They can also type
   the code on the start page.
3. The first person at the table is the host: they add bots, set the options
   and start the game.

A server can hold many tables at once; each one is separate.

## Game modes

The host chooses **Game mode** in the lobby before starting. **Tidewrights**
keeps the original setup and is the default for new tables and older saves.
**Classic** changes the resources, building names and costs. Both modes use
the same island generator, fog, card effects, titles and renown rules.

| Tidewrights | Cost | Classic | Cost |
| --- | --- | --- | --- |
| Walkway | 1 timber + 1 reed | Road | 1 brick + 1 lumber |
| Hut | 1 timber + 1 reed + 2 fish | Settlement | 1 brick + 1 lumber + 1 wool + 1 grain |
| Keep (upgrade) | 2 stone + 2 pearl + 1 fish | City (upgrade) | 3 ore + 2 grain |
| Lore card | 1 pearl + 1 stone + 1 reed | Development card | 1 ore + 1 wool + 1 grain |

## Run it on your own computer

    ./play.sh

starts the server and opens the start page (on a Mac you can also double-click
`start.command`). Ctrl+C stops it.

    ./play.sh 3

opens a new table in three tabs, each a separate player, so you can try a whole
game alone. Add `--fresh` to forget all saved tables first. You can also join
once and press "Add a bot" in the lobby.

Without the script: `node server.js`, then open http://localhost:8787. Another
port: `PORT=9000 ./play.sh`.

### Friends over Tailscale

1. Make sure Tailscale is connected on this computer.
2. Start the server and a table. On this computer the invite box already shows
   the Tailscale address (and the Wi-Fi one under "Other"), not `localhost`.
3. Friends must be able to reach this machine on your tailnet: either they are in
   the same tailnet, or you share this machine with them from the Tailscale admin
   console (Machines, then Share).

If macOS asks whether `node` may accept incoming connections, allow it.

## Host it online (Render)

The repository contains `render.yaml`, which tells Render everything it needs.

1. Push this folder to a GitHub repository (a private one is fine).
2. In Render choose **New**, then **Blueprint**, pick the repository and apply.
3. Open the `https://...onrender.com` address Render gives you, start a table
   and share the invite link.

Every later push to the repository is deployed automatically.

What to expect on Render's free plan:

- Render puts a free server to sleep after 15 minutes with nobody on the
  page, and the first visit afterwards takes about a minute. `render.yaml`
  switches this off with `TIDEWRIGHTS_KEEP_AWAKE=1`: the server then visits
  its own address every 10 minutes and stays up. That uses about 744 of the
  750 free hours a Render workspace gets each month, so remove the setting if
  you run other free services there. If you created the service by hand
  instead of from the blueprint, add the variable under **Environment**.
- To redeploy by hand: **Manual Deploy**, then **Deploy latest commit** (or
  **Clear build cache & deploy** to rebuild from nothing).
- Its disk is wiped on every sleep, restart and deploy. Games survive anyway:
  after every move each player's browser receives a sealed copy of the table,
  and hands it back when the server no longer knows the table. Players see
  "Bringing your table back" for a moment and carry on. The copy is encrypted
  with `TIDEWRIGHTS_SECRET` (Render generates it), so nobody can read hidden
  cards from it. At least one player has to come back with the browser they
  played in.
- On a paid plan you can also keep the save file on a disk: see the comments in
  `render.yaml`.

Other hosts: anything that runs Node 22 with `node server.js` works. The server
listens on `PORT` and answers `/healthz`. Set `TIDEWRIGHTS_SECRET` to any long
random text, and `PUBLIC_URL` to the public address. A `Dockerfile` is included
for hosts that run containers.

Anyone who knows the address can start a table, and anyone with a table's link
can watch it or take an empty or abandoned seat, so share links with friends
only. The server limits how many tables and requests one visitor can make.

## When someone drops out

- A closed tab, a locked phone or a lost signal reconnects by itself. The seat
  is remembered by the browser, so reopening the link (or the start page, which
  lists "Your tables") puts the player straight back.
- From a different browser or device: open the invite link and tap **I am
  (name)**. The seat shows up there as soon as the old connection is gone,
  which can take a minute or two after a lost signal.
- To move to another device on purpose, use Menu, then **Play on another
  device**: it shows a personal QR code and link that carry the seat.
- Meanwhile the others see the player marked Offline. The host can let a bot
  play that seat (the button appears next to the status after 20 seconds, or
  Menu, then Seats), and the player takes it back on return.
- A move sent on a bad connection is retried automatically and never applied
  twice.

## Good to know

- Tables are saved after every move in `data/save.json`. Stop and restart the
  server whenever you like; everyone reconnects where they left off. Delete the
  file (or `./play.sh --fresh`) to wipe all tables.
- Unused tables are cleared away: an empty one after 10 minutes, a lobby after
  12 hours, a finished game after 2 days, an unfinished game after 30 days.
- Rules are in the game under Menu, then How to play. Tapping a tile, market,
  building or player card explains it.
- Someone taking too long? Tap their player card (or the Nudge button that shows
  up after 20 seconds) to buzz their phone.
- Animations can be switched off in the Menu (they follow the phone's
  "reduce motion" setting by default).
- The dice are thrown in 3D. The server decides the roll; the browser plays the
  throw out in a small physics world and turns each die so the rolled number
  ends on top, then the table updates when the dice come to rest. With
  animations off, or on a device without WebGL, the flat dice show at once.

## Files

- `server.js` - web server, tables, live updates, saving, bots' turns
- `game/board.js` - random island generator and hex geometry
- `game/engine.js` - all the rules
- `game/bot.js` - the computer players
- `public/modes.js` - resources, terrain, names and costs shared by the game and browser
- `public/` - the page players see (`index.html`, `style.css`, `client.js`,
  `qr.js` for the invite QR code, and `dice3d.js` for the 3D dice)
- `public/vendor/` - three.js and cannon-es (both MIT), copied in as files so
  there is still nothing to install; only the 3D dice use them
- `render.yaml`, `Dockerfile` - hosting
- `test/simulate.js` - plays hundreds of bot games to check the rules
- `test/dice.js` - throws the 3D dice hundreds of times and checks they land on
  the numbers asked for
- `test/server.js` - starts the server and checks codes, rejoining and recovery

Run all the tests with `npm test`.
