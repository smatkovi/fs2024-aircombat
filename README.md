# fs2024-aircombat

Air combat for Microsoft Flight Simulator 2024: WW2 and jet dogfights against
computer-flown aircraft, with guns, IR missiles, flares, damage, tracers and
smoke.  A small program next to the sim does the fighting over SimConnect;
you fly your own aircraft as usual.  Windows and Linux (Steam + Proton).

## Install

Download the archive for your system from
[Releases](https://github.com/smatkovi/fs2024-aircombat/releases) and unpack it
anywhere.  Close the sim first.

**Windows:** double-click `Install into the sim.cmd`, then
`Start aircombat.cmd` (leave its window open while you fly).

**Linux:** in the unpacked folder run `./install.sh` (adds the
`aircombat` command), then `aircombat` (leave it running while you fly).

Nothing else is needed: the archives bring their own Node.js.

## Play

1. Start the sim, begin a free flight in a fighter and take off.
2. Open the **aircombat** panel from the toolbar at the top: pick a scenario,
   your side and the enemies (1-40 each), press **START**.  The fight
   appears around you once you are 300 m up and faster than 200 km/h.
3. Joystick button 1 fires the guns, 2 a missile (jets), 3 flares.
4. Out of ammunition or damaged?  Land, stop on a runway: the ground crew
   rearms and repairs you.

The panel also sets the **view distance** for aircraft beyond the sim's own
menu (applies after the next sim start).

> The toolbar button needs a panel definition the sim's SDK has to compile
> once (`panel/README.md`); until a release includes it, start fights from
> the terminal: `aircombat play ww2-3v3` (`aircombat list` shows all).

## What you get

* **Scenarios** (`aircombat list`)
  * `ww2-chase` - one fighter 600 m ahead, same direction, unaware of you
    for a few seconds: the easy start
  * `ww2-duel` - one fighter, head-on at 3 km
  * `ww2-bounce` - a fighter dives on you from the right rear
  * `ww2-pair` - two fighters
  * `ww2-bombers` - three bombers with tail/top/belly gunners and two escorts
  * `ww2-3v3` - you and two wingmen against three fighters
  * `ww2-escort` - you and three wingmen against three bombers and three escorts
  * `jet-chase` - one jet 900 m ahead, same direction, guns only
  * `jet-guns` - one jet, guns only
  * `jet-fox2` - one jet at 12 km, two IR missiles each, then guns
  * `ww2-30v30` / `jet-30v30` - you and 29 wingmen against 30 fighters
  * `jet-3v3` - you and two wingmen against three jets
  * `jet-2v1` - two jets at 15 km

  Any scenario takes `--wingmen N` (up to 39 computer wingmen on your side, flying
  your type in other liveries) and `--enemies N` (extra enemy fighters), e.g.
  `aircombat play ww2-duel --wingmen 2 --enemies 2` for 3 against 3.
* **Enemy AI**: lead pursuit into a gun solution, lag pursuit to keep energy,
  break turns and jinks when you are behind it, beaming and flares against
  missiles, missile shots, head-on collision avoidance, never flies into the
  terrain.  Skill `rookie`, `veteran` or `ace`.
* **Weapons**: ballistic bullets (muzzle velocity, drag, drop, dispersion,
  guns zeroed at the convergence range), IR missiles with proportional
  navigation, seeker cone/gimbal, aspect-dependent range, proximity fuse and
  flares that can decoy them.
* **Damage**: enemies smoke, roll off and spiral down; you take 2.5 times
  the hits an enemy fighter takes (`toughness`), lose hydraulics at 50 %,
  electrics at 80 % and the engine(s) when shot down, with "You're hit" /
  "Heavy damage" call-outs.  Everything is
  repaired when the scenario ends or the program quits.
* **Tracers, smoke and fire**: every fifth round is a glowing tracer streak,
  aircraft trail light smoke from 40 % damage and black smoke and fire from
  75 % and when going down, hits flash.  These are drawn with the objects of
  a small Community package that `aircombat install-effects` builds (on
  Linux, no SDK tools needed) and copies into the sim; restart the sim once
  afterwards.
* **Status box**: hull and ammunition bars, missiles/flares, wingmen,
  bandits, kills, the nearest bandit and warnings (missile, stall, pull up)
  in a small always-on-top window in the top-left corner (`hudPos`,
  `--no-hud`).
* **Sound cues**: gunfire, hit ticks, explosions, missile launch;
  a **gun aim tone** that beeps faster and higher as your lead solution
  closes and turns steady when bullets would hit; the **missile seeker
  growl** (low = target in the cone, high tone = locked); a **missile warning**
  that speeds up as the missile closes; spoken call-outs ("Bandit, four
  o'clock high, two miles", "Splash one", "Missile launch!") via espeak-ng.

The enemy aircraft are models already installed in your sim, picked by name
(`aircombat aircraft` shows the list and the choice).  In the WW2 scenarios
the sides follow your aircraft: fly a Bf 109, Fw 190, Me 262, Ho 229 or Zero and the enemies
are Allied fighters (Spitfire, P-51, ...) and bombers; fly an Allied fighter
and they are Axis.  Your guns match your aircraft too (Bf 109 G: 20 mm
MG 151 + 2 x 13 mm MG 131; Fw 190 A: 4 x 20 mm + 2 x 13 mm; Me 262: 4 x
30 mm MK 108 - few, slow, heavy shells; P-51: 6 x .50; Spitfire: 2 x 20 mm
+ 4 x .303).  Ho 229: 2 x 30 mm.  Wingmen of a Me 262 or Ho 229 fly a jet flight model so they keep up.
If nothing fitting is installed you fight copies of your own
aircraft.  Pin models in the config with `"models"`.

## From source

Needs Node.js 18+; on Linux also `pw-play` (PipeWire), optionally
`espeak-ng` and `xinput`; ImageMagick (`magick`) to build the sim package.

```sh
git clone https://github.com/smatkovi/fs2024-aircombat
cd fs2024-aircombat
npm install
node bin/aircombat.js install     # sim closed
node bin/aircombat.js             # = serve, for the panel
```

`node tools/release.js` builds the release archives into `dist/`.

On Windows the controls come through SimConnect (`"simBind"` in the config,
e.g. `"joystick:0:button:0"`), sound effects play through
`System.Media.SoundPlayer` and the voice through Windows speech; the
continuous tones (aim, missile growl, warnings) are Linux-only for now.

SimConnect must listen on TCP.  Nothing to configure under Proton: Wine
cannot bind the static port 500 from `SimConnect.xml` (ports below 1024
need root), but the sim also opens dynamic loopback ports, and aircombat
finds them on the wineserver (`ss -ltnp`) and connects there.  On Windows it
finds the sim by itself (named pipe or registry); set `"port"` in the config
only to force a fixed TCP port.

## The toolbar panel

`aircombat install` (sim closed) puts the `aircombat` package into the
Community folder: the effect objects and a panel with a button in the sim's
top toolbar.  Start `aircombat` (no command = `aircombat serve`) and leave it
running; it waits for the sim and connects by itself.  In the panel:

* scenario (WW2 / jets), your side 1-40 (you plus wingmen) and enemies 1-40
* enemy skill; traffic can be hit; spotting dots; tracers and smoke;
  invulnerable
* START / STOP, and while fighting: hull, ammunition, missiles, flares,
  wingmen, bandits, kills and the nearest bandit
* view distance: the object level of detail beyond the sim menu's maximum
  of 2 (aircraft are drawn farther away).  The sim rewrites its settings
  when it closes, so the value is written into `UserCfg.opt` right after
  the sim has closed and applies from the next start.

The panel's toolbar button needs a definition compiled once by the sim's
SDK tools (`panel/README.md`); until that is built and in `panel/prebuilt/`,
the package installs without the button.  `http://127.0.0.1:51780/` shows the
same panel in a normal browser while `aircombat` runs.

## Playing from the terminal

1. Start a free flight in a fighter.
2. In a terminal: `node bin/aircombat.js play ww2-duel` (or any scenario).
   It waits until you are airborne, 300 m above the ground and faster than
   200 km/h, then spawns the fight around you.
3. Fight.  Ctrl+C ends it and removes the enemies.

Out of ammunition or badly hit?  Land, stop on a runway and wait: after
3 s the ground crew rearms you (guns, missiles, flares) and patches the
hull, 15 s plus up to 40 s more for a wreck, shown as `GROUND CREW n%` in
the status box.  Hydraulic and electrical failures set by the damage are
undone as the hull is repaired.  Rolling off early keeps what is done so
far.  If the sim does not report the `ON ANY RUNWAY` variable, any full
stop on the ground counts.  When done the crew also sends the sim's own
REPAIR_AND_REFUEL, which fixes the sim's damage model and refuels
(ignored if the sim's realism settings forbid it).

The sim's own traffic (airliners and light aircraft around you) takes
hits too: nobody aims at it, but rounds that hit it count, it smokes, and
from half damage its engines are out: it is frozen and glides down under
our control (about 13:1, a flare just above the ground; a gentle, wings
level touchdown is a forced landing and it rolls out, otherwise it
crashes); shot down in the air it falls
(MSFS 2024 lets a client freeze and move airborne traffic, not parked
traffic and not remove it - parked wrecks burn where they stand and every
wreck stays until the flight ends).  Traffic within 4 km is followed every
frame, the rest is scanned twice a second.  `--no-traffic` turns this off.

Spotting dots (off by default, `--dots` or the panel): an aircraft more
than 1.5 km away is also drawn as a small dark speck on your line of sight
to it, about 3.5 px at 10 km on a 1080p screen, out to 20 km.  Without them
you see only the aircraft itself, as far as the sim draws it: raise the
object level of detail (`aircombat lod 4`, sim closed, or the panel), and
`aircombat rangetest` shows how far that is (an enemy moved out 1-12 km
straight ahead, each distance announced).

Plane will not fly?  `aircombat status` prints engines, failures, flaps,
gear and fuel; `aircombat repair` sends REPAIR_AND_REFUEL right away.
`--start-agl 100` starts the fight lower than the default 300 m.
The previous fight's log is kept as `play.prev.log`.

Controls (default, change them in the config):

| action  | joystick button | key          |
|---------|-----------------|--------------|
| guns    | 0 (trigger)     | Right Ctrl   |
| missile | 1               | Right Shift  |
| flares  | 2               | Menu         |
| restart | -               | Home         |
| end     | -               | End          |

The keys are read from X11 without grabbing them, so MSFS still sees them:
pick keys and buttons that have no binding in the sim.  `aircombat input`
prints button numbers and key codes as you press them.

Every recognised control is echoed in the terminal (`[guns]`), and joystick
buttons without a binding are reported, so a wrong button shows up at once.

Every fight is logged to `~/.cache/aircombat/play.log`, including the
position of every aircraft relative to you every 2 s.

Options: `--skill rookie|veteran|ace` (default rookie), `--wingmen N`,
`--enemies N`, `--god`, `--loop`, `--no-voice`,
`--no-failures`, `--no-aimtone`, `--volume 0.5`.

Spotting a fighter a few hundred metres away is hard in the sim; turn on
the aircraft labels in the sim's assistance options and listen to the clock
call-outs.

Other commands: `aircombat vistest` (inserts test aircraft in five
different ways in front of you; all of them render in MSFS 2024 as of
December 2026), `aircombat aircraft` (installed models and the enemy choice),
`aircombat calibrate` (pitch/bank as read from the sim - bank right and pull
up, both must read positive; if not, flip `signs` in the config),
`aircombat sounds`, `node tools/objects.js` (every aircraft within 50 km
with position), `aircombat selftest` (all scenarios headless, no sim),
`npm test`.

## Config

`~/.config/aircombat/config.json`, all keys optional:

```json
{
  "skill": "veteran",
  "toughness": 1.5,
  "joystick": "/dev/input/js0",
  "bind": { "guns": { "buttons": [0], "keys": [105] } },
  "models": { "ww2_fighter": "P-51", "ww2_bomber": "B-17", "jet_fighter": "F/A-18" },
  "signs": { "pitch": -1, "bank": -1 }
}
```

## How it works

* `src/flight.js` - point-mass flight model steered by a lift vector, with
  CLmax/structural g limits, induced and parasite drag, prop or jet thrust
  with altitude lapse, transonic drag rise.
* `src/ai.js` - the combat pilots.
* `src/weapons.js` - guns, bullets (swept hit tests in the target frame),
  missiles, flares.
* `src/world.js` - actors, damage, events; no sim dependency.
* `src/sim.js` - SimConnect via [node-simconnect](https://github.com/EvenAR/node-simconnect):
  reads your aircraft every sim frame, spawns frozen AI aircraft
  (`AICreateNonATCAircraft_EX1`) and sets their position and attitude every
  frame.
* `src/game.js` - glue, sound cues, failures.
* `src/fakesim.js` - a stand-in sim (`play --fake`) for testing without MSFS.

## Limits

* No visible tracers, muzzle flashes or explosions: the sim has no API for
  arbitrary effects, so those are sound only.  Burning enemies switch on the
  model's smoke system if it has one.
* Hit boxes are spheres around the aircraft.
* Your own aircraft's damage is limited to the failures SimConnect can
  toggle.

## License

MIT
