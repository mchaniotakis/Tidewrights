# Tidewrights

An original hex-tile building and trading game for 2 to 6 friends, played in the
browser on a computer or a phone. Run it on your own computer or host it online;
either way friends just open a link. Players need no accounts or installs.
The host uses Node.js 22 and the `ws` package for live raids.

## How a game starts

1. Open the game and press **Start a new table**. The table gets a six-character
   code, for example `KELP42`.
2. Invite friends from the lobby: **Copy link**, **Share** (the phone's share
   sheet), or **QR code** for a friend sitting next to you. They can also type
   the code on the start page.
3. The first person at the table is the host: they add bots, set the options
   and start the game.

A server can hold many tables at once; each one is separate.

## Modes

The host chooses the **Mode** in the lobby before starting: who plays against
whom.

- **Free for all** (the default) - everyone for themselves, 2 to 6 players.
- **2v2** - two teams of two, exactly 4 players.
- **2v2v2** - three teams of two, exactly 6 players.

In a team game:

- A seat's colour is its team: red and orange are the Embers, blue and violet
  the Tides, white and black the Gulls. In the lobby, tap **Sit here** on an
  empty place, or **Swap** to change places with a bot. The host can swap with
  anyone and can **Shuffle teams**.
- The teams take turns, so nobody plays straight after their own teammate.
- A team's renown is added together. The first team to reach the **team
  renown to win** (16 unless the host changes it) on one of its own turns wins.
- Teammates see each other's cards, and on your turn you can hand your
  teammate cards for nothing (Trade, then Teammate).
- The fog never raids your teammate and a Toll is never charged to them.
- A teammate's buildings do not block your walkways or cut your chain. You
  still build only from your own network.
- Bots play for their team: they leave their teammate alone, accept their
  offers when they can spare the cards, and pass on cards they have no use for.

## Styles

The host also chooses the **Style**: what the game looks and sounds like.
**Tidewrights** keeps the original setup and is the default for new tables and
older saves. **Classic** changes the resources, building names and costs. Both
styles use the same island generator, fog, card effects, titles and renown
rules, and both can be played in any mode.

| Tidewrights | Cost | Classic | Cost |
| --- | --- | --- | --- |
| Walkway | 1 timber + 1 reed | Road | 1 brick + 1 lumber |
| Hut | 1 timber + 1 reed + 2 fish | Settlement | 1 brick + 1 lumber + 1 wool + 1 grain |
| Keep (upgrade) | 2 stone + 2 pearl + 1 fish | City (upgrade) | 3 ore + 2 grain |
| Lore card | 1 pearl + 1 stone + 1 reed | Development card | 1 ore + 1 wool + 1 grain |

## Raids

When the fog lands on a tile, the player who moved it raids whoever has a
building there. The host chooses in the lobby how raids are settled: **Live**
(the default for new tables), **Duel** or **Plain**. Whichever it is, a raid
takes at most 1 card from a player with a hut on the fogged tile and at most
2 from a player with a keep there.

In a duel or a plain raid the player who moved the fog picks one of the
players on the tile. In a live raid nobody is picked: everybody with a
building on the tile has their village in the raid.

### Live raids

For a minute everybody at the table is on one island, each steering a
character on their own screen. The host sets the length in the
lobby: 30, 45, 60 or 90 seconds (a game started before that could be chosen
keeps its raids of 30 seconds). A raid has three parts: the stores, the
wrecks and the fog.

- **Every player with a building on the fogged tile has a village on the
  island**, with five stores, one for each resource they hold. That goes for
  whoever moved the fog as well, and for their teammate: the fog is no
  friend of the one who moves it. A raid starts when at least one of those
  villages belongs to somebody the fog mover can raid and who holds a card.
- One village lies in the middle. Two or more lie spread around the middle,
  and the island is bigger the more there are. Each village is drawn in its
  owner's colour, with their name in it.
- Whoever has a village starts in it (a teammate without one starts there
  too). Everybody else lands on a beach of their own; whoever moved the fog
  lands nearest the middle.
- Everybody can raid everybody who is not on their side: the players from
  the beaches raid any village, and the players with a village can leave it
  to raid a neighbour's. Nobody takes from a village of their own side.
- Stand in a store for a moment to take a card, then carry it home: to your
  own beach, or to the middle of your village if you have one. There it is
  yours. No more cards are out of a village's stores at a time than that
  village may lose (1 for a hut, 2 for a keep), and each village is counted
  by itself, so nobody loses more because others are raided too.
- **Arrows** at the edge of the screen point the way: a yellow one to where
  you want to be next, and, while the stores are open and your hands are
  free, one to each village that can still lose a card, in its owner's
  colour and with their name.
- Anybody can strike anybody who is not on their side. Whoever is hit is
  knocked down for a moment and drops the card they carry where they stood.
  Anybody else who walks over it has it, and carries it home; somebody of
  the side it was taken from who touches it puts it back in its store.
- Everybody has 2 **hearts**, and a hit costs one. Whoever has none left is
  carried back to where they started (their beach or their village), is out
  of the fight for a few seconds, and comes back with both. A hit that the Knight's shield stops costs nothing. (A character that
  has trained for it has 3 hearts: see Training below.)
- Your own beach is out of the fight: nobody else can set foot on it, and
  nobody on their beach strikes, is struck or uses an ability.
- **The stores are shut** when the first part of the raid is over (after 24
  of 60 seconds: two fifths of the raid, and never less than 15 seconds;
  with several villages, where the ways are longer, after half the raid and
  never less than 20 seconds). A card that is out of its store by then can
  still be carried home or put back. If none is, the raid is beaten back.
- Then **the sea brings more**: twice a wreck comes ashore with one card from
  the bank in its chest, the first as the stores are shut and the second a
  good while later. A wreck is seen drifting in some seconds before it lands.
  Its card has a blue edge and is for anybody, and is carried home like any
  other: to your own beach, or to the middle of your village.
  It can be knocked out of anybody's hands like any other card. Which cards
  the wrecks hold is drawn when the raid starts, and is told to nobody.
- For the last quarter of the raid (15 seconds at most) **the fog rolls in**:
  everybody sees only the figures and cards near themselves or a teammate.
  The island itself stays in view. Somebody who only watches sees everything.
- The raid runs its full time, unless nothing is left to carry off: no
  village can lose anything more and both wrecks are empty. A card that is
  not home when time is up stays where it came from.

The cards out of the wrecks come from the bank, on top of what the raid
takes: a player who is raided loses no more than before (1 card for a hut,
2 for a keep), and may win one back from the sea. When the raid is over the
table is told who took what from whom (those who were in the fight are told
which cards, everybody else how many).

In a team game teammates share a village: both start in it, both bring their
cards home to it, and neither takes from it. When only one side has villages
on the tile, the raid is the same as before: that side defends and everybody
else raids.

On a phone the left thumb walks and the right thumb fights: a stick at the
bottom left, which moves under the thumb wherever it is put down, and three
round buttons on the right that strike and use your two abilities. A button
that is not ready fills up like a clock, with the seconds left in the middle,
and blinks when it can be used again. On a computer: the arrow keys or WASD to
walk (or click where to go), Space to strike, Q and E for the abilities. The
view follows your own figure, a small map shows the whole island, and arrows
at the edge of the screen point to where you may want to be when that is off
the screen. A figure whose player does not touch it is steered by the game, as the
bots' figures are.

A raid is drawn as pixel art, in the style of Kenney's
[Tiny Dungeon](https://kenney.nl/assets/tiny-dungeon): the characters, their
weapons and the chests are tiles of that pack, and the island, the cards, the
icons, the effects and the writing are drawn to match. Everything is shown in
whole screen pixels, so it stays crisp on any screen. With animations switched
off in the Menu the screen does not shake and fewer sparks fly.

Everybody fights as one of six **characters**, picked in the lobby (the host
picks for the bots) and kept for the whole game. Each has a trait that is
always on, a small ability, and a big one that takes longer to come back.

| Character | Trait | Small ability | Big ability |
| --- | --- | --- | --- |
| Knight | Shield: stops one hit every 6 seconds | Bash: throw back every opponent next to you | Wall: a stone wall rises where you stand |
| Wizard | Cloak: opponents see you only from close by, or when you carry a card | Blink: jump a few paces ahead, through anything | Mist: opponents in the cloud are slow and cannot strike |
| Druid | Long staff: your strike reaches farther | Roots: an opponent nearby cannot move or take a card | Vines: drag every opponent nearby to you, and slow them |
| Thief | Quick hands: empty a store twice as fast, pick up loose cards from farther away | Snatch: take the card out of an opponent's hands | Smoke: the opponents around you cannot strike or use abilities |
| Barbarian | Tough: knocked down for half as long | Charge: dash at an opponent ahead and knock them down | Whirl: knock down every opponent around you |
| Ranger | Light feet: a card hardly slows you down | Sprint: run much faster for a moment | Dodge: for a moment nothing can touch you |

#### Training

Where raids are fought live, the lore deck holds **Training** cards: 5 on top
of the usual 22 for up to four players, 7 on top of 31 for five or six. A
Training card is played like any lore card (after the roll, one lore card a
turn, not on the turn it was bought), and whoever plays it picks one thing for
their character to learn. It is learned for the rest of the game and counts
in every raid, whether that player raids or defends.

| Upgrade | What it does |
| --- | --- |
| Stout heart | 3 hearts instead of 2 |
| Drill | Both abilities are ready a quarter sooner |
| Mastery | The character's own trait grows stronger (below) |

| Character | Trait, mastered |
| --- | --- |
| Knight | The shield stops one hit every 3 seconds, not every 6 |
| Wizard | Opponents see you only when they are almost next to you, or when you carry a card |
| Druid | The strike reaches farther still |
| Thief | Empties a store three times as fast, and picks up loose cards from farther still |
| Barbarian | Back up almost at once: knocked down for a quarter as long |
| Ranger | A card does not slow you down at all |

Each of the three can be learned once, so a character is fully trained after
three cards; a Training card cannot be played after that. Everybody sees who
has trained: the table is told when it happens, a player's sheet lists what
their character has learned, and in a raid a star stands after the hearts
under a name for each thing learned. Bots play a Training card as soon as
they may: the heart first, then mastery, then the drill. A game of duels or
plain raids has no Training cards.

With the game steering every figure at a table of three, whoever moved the fog
brings home about 1.2 cards a raid (out of the stores and the wrecks
together) with an untrained character and about 1.6 with a fully trained one;
a fully trained defender gets about 0.4 cards more out of the wrecks than an
untrained one. Of the three, the heart does most for the bots and the drill
least, and for the Knight mastery does most. People who time their abilities
will get more out of the drill than the bots do. The numbers are at the top
of `public/arena.js` (`DRILL`, `MASTER`, and `HEARTS` for the hearts), and how
many Training cards the deck holds is `TRAINING_CARDS` in `game/engine.js`.

With several villages on the island and the game steering every figure, a
player with a village first guards it and goes raiding when nobody has come
near for a while (whoever moved the fog goes at once). About three quarters
of what may be taken is carried off when two players raid each other alone,
and about nine tenths at a full table; two teams with a village each take
about a quarter of it from each other.

When the game steers every figure, a raid of a minute on one village lasts
about 50 seconds and always reaches the fog. A raid on a hut comes away with a card of the
stores about nine times in ten, and at a table of three about three quarters
of those cards go to whoever moved the fog. Nearly always both cards out of
the wrecks come home; the defenders get about one of the two when one side
raids them, and fewer the more sides there are. A figure loses both its
hearts two or three times in a raid. How people fare against each other will
differ. Every number of the fight (speeds, reach, hearts, when the stores are
shut, how many wrecks come and with how many cards, how far one sees in the
fog) is at the top of `public/arena.js`.

The server runs the fight every 33 ms. The player's screen predicts movement
and replays inputs the server has yet to acknowledge. Turns, stops and attacks
go out immediately. The screen shows opponents about 43 ms behind the incoming
stream on a steady connection, allowing up to 100 ms when arrivals vary.
For a melee strike the server can check where a walking opponent was on that
screen, up to 180 ms back. A shield, dodge or safe beach still protects them.

Press strike or either ability in the last 100 ms of its cooldown or a stun
to queue one use. Turn and cast together to charge, teleport or step out of a
barricade in the new direction. During a charge the last movement command
takes effect on landing. A strike right after a teleport uses the new position.
The screen previews your movement and casting immediately. The server confirms
the result, including who was hit, and corrects the preview if the cast failed.

The server keeps the clock. `TIDEWRIGHTS_SKIRMISH_READY`
sets the countdown before a live raid, in milliseconds (3000).
`TIDEWRIGHTS_SKIRMISH_TIME`, when it is set, overrides the length every table
chose (in milliseconds; the tests use it for short raids). A wreck that would
come ashore in the last 5 seconds of a raid does not come, which only happens
in a raid shorter than a table can choose.

#### Practice raid

While a table waits in the lobby, everybody who has sat down has a **Practice
raid** button under their character (when raids are fought live). It asks
whether you want to raid, to defend or to try two villages, and then puts
your character on the island with two bots: as the raider you and one bot
raid the third, as the defender the two of them raid you, and with two
villages you and one bot have a village each while the third comes from the
beach. It is a raid on a keep (at most 2 cards from a village), with the
wrecks and the fog, and it lasts as long as the table's raids.

Two more choices try an attack on a neighbour (see below): **Attack**, where
you break two buildings of a bot while another bot throws rocks at you from a
boat, and **Rocks**, where two bots fight and you are the one in the boat,
with three rocks.

Nothing is at stake and nothing of it is kept: the fight runs in your own
browser, with the same code the server runs (`public/arena.js`), and the table
hears nothing of it. The × at the top right, or Escape, ends it, and so does
the start of the game. You can change your character and try again.

#### Attacking a neighbour

Where raids are fought live, there is a second way to fight, and it needs no
fog. On your own turn, once you have rolled, the **Attack** row of the build
list lets you attack a **neighbour**: somebody who is not on your side and has
a building on a tile where you have one too.

- An attack costs 1 timber + 1 stone (1 lumber + 1 ore in the classic style),
  paid at once and whatever comes of it. You can attack once in a turn.
- You say what you have come for. **Plunder**: up to 2 cards from their
  stores, or 3 from somebody with a keep on a tile you share. **Break**: up
  to 2 of their buildings on the tiles you share.
- It is a fight of 30 seconds between the two of you alone, in the
  neighbour's village on a small island. There are no wrecks and no fog, and
  the stores are never shut.
- To break a building, stand at its wall for 3 seconds. A hit stops you and
  you start again. A **broken building** still stands, keeps its renown and
  can still be raised to a keep, but it gathers nothing for as many rolls as
  there are players at the table (one full round). On the board it is grey,
  with the number of rolls left.
- Both fighters have a heart more than in a raid, and the one who is attacked
  has another on top. An attacker who loses every heart is carried off and
  the attack is over: what was carried home or broken by then counts.
- **Everybody else looks on from a boat** (teammates too), with rocks to
  throw at either of the two: 2 each at a table of up to four, 1 each at five
  or six. A boat sails round the island: point the stick (or the arrow keys)
  to the side of the island you want to be on. A rock flies 12 paces at most,
  so sail close. Hold a fighter's button (Q or E) to aim and let go to throw:
  the ring round them shows how far off the rock may land. It closes in over
  a second and a half, and your boat is slow while you hold. A rock knocks a
  figure down for a moment and costs no heart, and whoever keeps moving is
  hard to hit.
- Whoever was attacked is **left in peace** (a white flag on their card):
  nobody can attack them again until they have ended a turn of their own.
  The fog can still raid them.

Between two bots of equal strength about two attacks in three come to
something: a plunder carries off 0.9 cards on average, and an attack on two
buildings breaks 0.8 of them. Bots attack now and then, more often when a
neighbour is close to winning.

### Raid duels

A raid of hidden picks, with no figures to steer:

- The cards of the player being raided are five stores, one for each resource.
- The raiders place two **strikes** and the defenders two **guards**, each on a
  store of their choice. In a team game each teammate places one; otherwise
  one player places both.
- Everyone picks at the same time and has 8 seconds. Teammates see each
  other's picks; the other side sees nothing until the raid is over. A pick
  that is not made in time lands on a random store.
- A guard stops every strike on its store. Each strike that gets through takes
  one card from that store, or any card if the store is empty. The cards go to
  the player who moved the fog, whose strike lands first.
- Afterwards every strike and guard is shown to the whole table. Which cards
  were taken is told to the two sides only.

If both sides spread their picks at random, a raid takes 0.9 cards from a hut
and 1.2 from a keep on average, and one raid in ten is beaten back completely.
Reading the other side is what moves those numbers. Bots strike and guard for
themselves.

The server keeps the clock. To give your table more or less time, start it with
`TIDEWRIGHTS_DUEL_CLOCK` set to the number of milliseconds (8000 by default).

### Plain raids

A raid takes one random card at once, as it always did. A game that was
started before raids could be fought keeps that rule until it ends.

## Run it on your own computer

    ./play.sh

installs the server dependency on first use, starts the server and opens the start page (on a Mac you can also double-click
`start.command`). Ctrl+C stops it.

    ./play.sh 3

opens a new table in three tabs, each a separate player, so you can try a whole
game alone. Add `--fresh` to forget all saved tables first. You can also join
once and press "Add a bot" in the lobby.

Without the script, run `npm ci` once, then `node server.js` and open http://localhost:8787. Another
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

Other hosts can run `npm ci` and start Node 22 with `node server.js`. Forward
WebSocket upgrades on `/arena` for the fastest controls. If the socket is
unavailable, players use HTTP requests and the board's event stream. The server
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
- On a phone the game is played sideways. A phone that is held upright is
  asked to turn.
- The browser bars can go: "Full screen", in the lobby and in the Menu, hides
  them on Android and iPad. An iPhone does not let a page do that, so there the
  button explains how to add the game to the home screen. The icon opens without
  bars, at the player's own seat.
- Animations are on by default and can be switched off in the Menu.
- If the game feels slow on a device, add `&perf=1` to the table's address. A small
  meter shows the frames drawn per second, with two buttons to switch the glass
  blur and the drifting waves off and see what each one costs.
- The dice are thrown in 3D. The server decides the roll; the browser plays the
  throw out in a small physics world and turns each die so the rolled number
  ends on top, then the table updates when the dice come to rest. With
  animations off, or on a device without WebGL, the flat dice show at once.

## Files

- `server.js` - web server, tables, live updates, saving, bots' turns, the
  clock of a raid duel, and the running of a live raid
- `game/board.js` - random island generator and hex geometry
- `game/engine.js` - all the rules
- `game/bot.js` - the computer players
- `public/styles.js` - the styles (resources, terrain, names and costs), the modes
  and the teams, shared by the game and the browser
- `public/arena.js` - the whole fight of a live raid (the island, the six
  characters, the figures the game steers), shared by the server and the browser
- `public/pixels.js` - the pixel art of a live raid that is our own (cards,
  icons, huts, boats, effects, a small font, and the painter of the island)
- `public/raidview.js` - draws a live raid on one canvas: the island, the
  figures and their animations, the effects, and the clock, loot and small map
- `public/tiny-dungeon.png` - the sprite sheet of Kenney's Tiny Dungeon (CC0,
  see `public/tiny-dungeon-license.txt`)
- `public/` - the page players see (`index.html`, `style.css`, `client.js`,
  `qr.js` for the invite QR code, and `dice3d.js` for the 3D dice)
- `public/raidnet.js` - live raid transport, interpolation timing and input replay
- `public/vendor/` - three.js and cannon-es (both MIT), bundled for the 3D dice
- `render.yaml`, `Dockerfile` - hosting
- `test/simulate.js` - plays hundreds of bot games to check the rules, and
  thousands of raids and attacks
- `test/raidnet.js` - checks strike timing, lag compensation and input replay
- `test/pixels.js` - checks that every picture of a live raid builds, and that
  every character has a body, a weapon and an icon for each ability
- `test/dice.js` - throws the 3D dice hundreds of times and checks they land on
  the numbers asked for
- `test/server.js` - starts the server and checks codes, rejoining, recovery,
  the raid clock, live raids and an attack on a neighbour

Run `npm ci` once, then run all the tests with `npm test`.

## Credits

The characters, weapons and chests of a live raid are from
[Tiny Dungeon](https://kenney.nl/assets/tiny-dungeon) by Kenney
(www.kenney.nl), released under Creative Commons Zero (CC0).
