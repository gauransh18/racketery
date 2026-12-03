# Racketery

Your phone is the racket. Or the paddle, or the bat.

Low-poly **badminton, table tennis, tennis, pickleball, squash and cricket** in the browser. The game runs on a laptop or TV; phones join by scanning a QR code and stream their gyroscope, and the racket on screen copies the phone's exact angle. Nothing to install on the phone.

**Play: [play.racketery.workers.dev](https://play.racketery.workers.dev)**

![Cricket: batting against a CPU bowler, the bat follows the phone](docs/cricket.jpg)
![Table tennis](docs/tabletennis.jpg)

- **The phone is the racket.** Gyro fusion on the phone, prediction on the screen: the on-screen racket stays within about 1–2° of the phone in a 12 rad/s swing.
- **Cricket with real bat physics.** No shot list: where the ball goes comes from the bat's measured angle and angular velocity at contact, so the face, the back of the bat, edges, toe and handle all behave differently. Contact is judged on phone-timestamped poses, so network jitter doesn't change the result.
- **Modes:** 1 player vs CPU, practice with timing feedback (early/late in ms), local 2 players in split screen, and online matches between two screens (server-authoritative with lag compensation).
- **Direct link:** phones connect to the screen over WebRTC when they can, with the server as fallback.
- **Runs anywhere:** a small Node server for local play, or Cloudflare Workers + one Durable Object for the hosted version.
- Pure, headless-tested game logic (`public/shared/`): physics, shot solvers, rules, AI, fuzz tests.

Built with three.js, Web Audio (all sounds synthesized), WebRTC, WebSockets, Node and Cloudflare Workers.

## Run

```bash
npm install
npm start
```

Open http://localhost:8080 on the computer, scan the QR code with a phone on the same Wi-Fi.

The phone page is served over HTTPS (iOS only gives motion sensors to secure pages) with a self-signed certificate stored in `.cert/`. Each phone shows a warning the first time: on iPhone tap **Show Details → visit this website**, on Android **Advanced → Proceed**.

### If a phone can't connect

- macOS asks once whether `node` may accept incoming connections. Click **Allow**, or phones fail silently (System Settings → Network → Firewall to change it later).
- Guest/office Wi-Fi often blocks devices from seeing each other. Use a home network, or turn on your phone's hotspot and join the laptop to it. That also works with no internet at all.
- Make sure the URL under the QR code shows your laptop's Wi-Fi IP. Override with `LAN_IP=192.168.x.y npm start`.

## Sports

Pick **Badminton**, **Table tennis**, **Tennis**, **Pickleball**, **Squash** or **Cricket** in the lobby. Every mode (1P, Practice, 2P split screen, Online) works with the racket sports; cricket has its own local modes (below).

Tennis, pickleball and squash (`public/shared/ball/`) share one physics module (drag, topspin/backspin, floor bounces, net, walls; sub-stepped plane crossings) with sport configs:
- **Tennis**: serve into the diagonal box (second serve after a fault, lets), volleys allowed, one bounce; real scoring (15-30-40, deuce, advantage, games; set to 1, 3 or 6 games).
- **Pickleball**: underhand serve past the kitchen; the two-bounce rule and no volleys from the kitchen (enforced by where you're moved, never by surprise faults); rally scoring to 11, win by 2.
- **Squash**: both players share the court facing the front wall; the ball must hit the front wall above the tin and below the out line before the floor; side/back wall out lines; one bounce; serves land in the opposite back quarter; PAR to 11.
- Each sport: shot solver fuzz-tested (lands on target, clears the net / hits the front-wall spot), legal serves, per-rule tests, CPU games, timing windows, replica sync, reachability (`test/court.test.mjs`, `test/squash.test.mjs`).


Cricket batting (`public/shared/cricket/`, screen side in `public/js/host/cricket.js`): a CPU bowler, your phone is the bat.
- **Grip:** hold the phone like the bat handle, top up. The back of the phone is the bat's face (pale willow); the screen side is the back of the bat (darker, raised spine, red sticker).
- **No shot list.** Where the ball goes comes only from physics: at contact the bat's measured orientation gives the face normal, its gyro angular velocity gives the bat speed at the contact point, and the ball bounces off that surface. Front face, back of the bat, edges (outer 28% of the width), toe and handle all come from where the ball meets the bat. Soft hands (slow bat) deaden the ball.
- **Measured, not guessed:** every orientation sample carries the phone's own timestamp. The screen maps them onto its clock (NTP-style minimum offset plus half the round trip) and keeps a short history; contact is checked against that history on a timeline running just behind the displayed one (its p90 jitter), and between samples the pose is integrated by its angular velocity. Fuzz-tested: the same swing sampled at 120 Hz with no delay or at 60 Hz with 30 ± 15 ms jitter gives the same contact zone and direction within a few degrees.
- **Bat calibration on screen:** before your first ball the screen shows a gold upright bat and your bat as the phone holds it. Take your stance and hold still for a second: however you hold the phone (leaning, twisted, turned) becomes the upright bat facing the bowler (a fixed grip offset, so every later movement is still the phone's own). Redo it with Calibrate on the phone or `C`. Phones sense angle, not position; where the bat is comes from the footwork below.
- **Footwork** is automatic (the hands move to the ball's height and most of the way to its line along the bat's measured angle); the bat's angle and timing are yours.
- **Modes:** 1 Player (bat your overs, or chase a target), Nets (endless, no wickets), 2 Players taking turns (second innings chases the first; one phone can be passed over). 1, 2 or 5 overs, 3 wickets. Out: bowled or caught. Local only (not online).
- **Bowler:** pace, swing, seam and spin with yorker/full/good/short/bouncer lengths per level; deliveries are aimed at a line at the stumps (fuzz-tested to pitch before the stumps).
- **Fielding:** 10 fielders; each fielder gets one chance at a catch before the first bounce (harder on the run or when it's flying fast; a drop stays dropped), and a caught or fielded ball stops in their hands; on the ground a fielder dives for anything close and cuts off slower balls; hard-hit balls into gaps reach the rope.
- **Keyboard:** `Space` swing, `A`/`D` aim, `W` loft, `S` block.
- Not yet tested with a real phone in hand: the timestamp pipeline is tested with a scripted phone over the real network path.

Table tennis (`public/shared/tt/`):
- Ball with drag, topspin/backspin (Magnus) and spin-aware bounces; table, net and floor contacts are sub-stepped so a 25 m/s smash can't pass through the net.
- Shots: hard swing on a high ball = smash, normal = topspin drive, softer = block, soft = push (backspin, short). The solver aims for the first bounce on the opponent's half and always clears the net (fuzz-tested).
- Serve bounces on your half first, then theirs (fuzz-tested). Net-clipping serve that lands legally = let.
- Rules: the ball must bounce on your side before you can hit it; a second bounce, missing the table, or hitting your own half loses the point. Serve changes every 2 points (every point from 10-10); win by 2, no cap.
- Shorter, tighter timing windows than badminton; feel settings (press `T`) are saved per sport.
- `TTMatch` extends the badminton `Match`, so swing judging, lag compensation, replica sync and online play are shared; `public/shared/sports.js` creates the right match everywhere.

## Modes

- **1 Player vs CPU**: easy / medium / hard.
- **2 Players (local)**: two phones, or a phone and the keyboard, or two keyboards. **Split screen** (default): each player gets their own half, behind their own racket, in third or first person, with their own timing feedback and hit glow. **One side view** is the classic broadcast camera.
- **View** (1P and Practice): third person behind your player, or first person from their eyes. In first person you see your racket arm and the screen edge glows gold when the shuttle is in reach. 2P always uses the side view, since both players share one screen.
- **Practice**: a CPU coach feeds you shots with no score. Every swing is rated *perfect*, *early* or *late* (with milliseconds) on the TV and the phone.
- Keyboard: P1 `Space` swing (hold `W` smash, `S` soft, `A`/`D` aim). P2 `Enter` (`↑`, `↓`, `←`/`→`). `Esc` back to menu.

## How the racket works

- **No people, just rackets.** Each player is a floating racket (badminton) or paddle (table tennis) that takes the phone's exact orientation. It rests at the racket hand and reaches for the incoming shuttle/ball so the head meets it at contact (measured: within ~5 cm median).
- **Gravity-true tilt.** Calibrate only records which way the screen is; tilt and twist come from real gravity, so the racket's angle is the phone's angle.

- Players move automatically to the shuttle. Your job is timing, power and aim.
- The phone detects swings itself (peak of rotation speed) and sends one `swing` message with power and the racket's orientation.
- **Power + contact height** pick the shot: hard swing on a high shuttle = smash, hard = clear/drive/lift, soft = drop or net shot.
- **Aim** comes from where the racket face points at contact (`public/shared/input.js`).
- Calibrate any time the on-screen racket drifts from your hand.
- A gold ring lights up at your feet while the shuttle is in reach (toggle in Feel settings).

## Phone ↔ screen link

- **Direct link (WebRTC):** after joining, each phone opens a direct data connection to its screen over the local network. The server only introduces them. Racket orientation then never touches the server (lower lag, no server cost for local play). The phone shows `P1 · direct` or `P1 · via server`; so do the lobby and the `T` panel.
- **Fallback:** if a direct link can't form (some routers isolate devices, or WebRTC is unavailable), everything keeps working through the server.
- Swings and buttons go both ways at once; the screen ignores the duplicate. Online matches read the server copy, so lag compensation there is unchanged.
- **Local lag compensation:** in 1P, Practice and local 2P, the screen back-dates each phone swing by that phone's measured one-way delay (≤250 ms), the same idea as online.
- **Swing check:** the first time you calibrate, the phone asks for 3 normal swings and sets sensitivity so a normal swing is a clear and a hard one smashes. Redo it any time under Settings.

## Racket tracking

- **Gyro fusion (phone):** the gyroscope drives the racket at full sensor rate with no smoothing lag; orientation events only correct drift while the phone is fairly still. Browsers label gyro axes differently, so the phone learns the mapping from your first few seconds of movement (least-squares fit), saves it, and relearns if it ever disagrees. Settings on the phone shows the tracking mode.
- **Streaming:** sent on every sensor update (up to ~120/s) with angular velocity.
- **Prediction (screen):** the racket is extended forward by its angular velocity to cancel network and frame delay, then lightly smoothed.
- Measured with `test/spin-phone.mjs` (12 rad/s swing): on-screen error median 1.3°, worst 2.5°, down from 11.7° / 19.4° without prediction.

## Feel settings (press `T`)

Live sliders, saved in the browser: game speed, early window, late grace (absorbs phone lag), reach, perfect window, hit-cue ring, screen shake. The panel also shows each phone's update rate, network lag and last swing power/aim. The phone shows a live graph of swing speed against the trigger line; use its sensitivity slider if swings don't register.

## Layout

```
server/            HTTP :8080 + HTTPS :8443, room relay over WebSocket
public/shared/     pure game logic (no DOM / Three.js): physics, shot solver, rules, AI
public/js/host/    Three.js renderer, lobby, HUD, audio
public/js/controller.js   phone sensors + swing detection
test/              headless sim tests, fake phone controller
```

`public/shared/` has no browser dependencies on purpose: the online mode can import the same `Match` in Node and run it on the server.

## Tests

```bash
npm test                                    # all sports' sims, solvers, rules, timing, fusion, cricket contact
npm run test:online                         # real server + two laggy sites (~60 s); SPORT=tabletennis for TT
node test/fake-online-friend.mjs CODE|new   # bot opponent for an online match in the browser
node test/fake-controller.mjs ROOMCODE Bot 20   # joins a running room as a fake phone
```

## Online multiplayer

Each player has their own screen and phone. One opens **Online → Create match** and shares the 5-letter code; the other opens the same game address, picks **Online**, types the code and **Join**. Both press **Ready** (or Start / Next on the phone).

How it works:
- The server runs the real match (`server/online.js`, same `Match` as offline). Screens render a local copy kept on the server's clock (`public/shared/netclient.js`). Between hits the shuttle's flight is deterministic, so the incoming shot is drawn exactly where the server has it.
- Phones send swings straight to the server, not through the screen. The server measures each phone's lag and judges the swing at the moment it really happened (up to 250 ms back). Tested at 70 ms each way: well-timed swings average 5 ms off with this, 67 ms without.
- Your opponent's racket follows their real phone. Feel settings that change the rules (speed, windows, reach) are locked online so both sides play the same game.
- Limit: a swing arriving after the shuttle already landed can't undo that point.
- Trust: keyboard swings carry the screen's own timestamp, so a modified client could pick its timing within 250 ms. Fine between friends; phone swings are timed by the server.

### Cloudflare deployment

The same server code runs on Cloudflare Workers: static files from Workers Static Assets, and one Durable Object (`Hub`, in `worker/index.js`) running `Rooms` + `Online` with all WebSockets.
```
npm run cf:dev      # local Cloudflare runtime on http://localhost:8787
npm run cf:deploy   # build dist/ and deploy (needs `npx wrangler login` once)
TARGET=http://localhost:8787 npm run test:online   # run the online tests against it
```
After `cf:deploy`, the live Durable Object can keep running the old server code for a few minutes. Screens and server exchange a protocol version (`PROTOCOL` in `public/shared/sports.js`; bump it when messages change): an outdated page reloads itself, and with an outdated server, online play pauses with "server is updating" instead of misbehaving. Wait for that to clear before testing a deploy.

`cf:build` stamps every script, stylesheet and import with a build version (`?v=…`), so right after a deploy a browser can't mix old cached modules with new ones.

The match loop only runs while a match is being played, so the Durable Object can sleep when nobody is connected. Free plan uses SQLite-backed Durable Objects; no storage is actually used (state lives in memory).

### Playing over the internet

Both screens and phones must reach the same server.
- **Same Wi-Fi:** works as is (each person opens `http://<host-ip>:8080`).
- **Host from your computer (free):** `npm run online`. It opens a Cloudflare quick tunnel (`brew install cloudflared` once), starts the server with that public address, and keeps the Mac awake. The lobby and QR code use the public address, so phones get a real certificate (no warning) and your friend sees which address to open. The address changes every run; quick tunnels have no uptime guarantee, fine for friendly games. Tested with a bot friend on this same machine going out through the tunnel: ~21 ms round trip, both screens agreed on every point. A real remote friend adds their own internet delay, which lag compensation covers.
- **Cloud host** with long-lived WebSockets (Fly.io, Render, Railway; not serverless): `npm start` with `PORT` from the host, `NO_HTTPS=1` and `PUBLIC_URL` set to the app's https address.


## License

MIT. See [LICENSE](LICENSE).
