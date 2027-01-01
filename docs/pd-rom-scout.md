# pd-rom scout — zophar listings vs corebump roadmap

scouted 2027-01-01. inventory only; nothing downloaded. source index
https://www.zophar.net/pdroms.html (js-rendered, near-empty text fetch);
per-system pages at `pdroms/<system>.html`.

## bar

same as homebrew pack: clean-with-evidence means author identified plus
redistribution terms found (license text, author statement, or archive
readme terms). zophar's "public domain" label is not evidence — the nes
page lists the Codemasters Game Genie menu rom, Elite, and ripped-asset
demos under it. source-included is not a license. clones need asset and
music checks, not just code authorship. unclear stays unclear until the
archive readme is read; that read is the next step per candidate, not a
bulk download.

classes: **clean** (evidence in hand), **candidate** (original homebrew,
author known or source included, terms not yet verified — verify readme
before bundling), **unclear** (authorship/assets unknown), **exclude**
(commercial, ripped assets/music, or unreleased commercial beta).

## summary

| system | zophar page | listings | clean | candidate | exclude named |
|---|---|---|---|---|---|
| snes (slice 7) | pdroms/snes.html | 19 | 0 | 9 | 6 |
| gb/gbc (slice 8) | pdroms/gameboy.html | 32 | 1 | 14 | 6 |
| gba (slice 9) | pdroms/gba.html | 74 | 0 | ~35 | ~18 |
| genesis | pdroms/genesis.html | 27 | 1 | 12 | 8 |
| neo geo pocket | pdroms/ngpc.html | 14 | 0 | 10 | 2 |
| pc engine | pdroms/tg16.html | 6 | 0 | 3 | 2 |
| virtual boy | pdroms/vboy.html | 1 | 0 | 1 | 0 |
| chip-8 | pdroms/chip8.html | 2 packs | 0 | 2 | 0 |
| sms, game gear, atari 2600/7800, c64, wonderswan | none found | — | — | — | — |

no zophar pd listing found for sms, game gear, atari 2600/7800, c64, or
wonderswan (slugs tried: sms, mastersystem, segasms, gamegear, atari,
atari2600, a2600, c64, wonderswan, ws — all return the empty shell).
those systems need another source when their slice comes; pdroms.de and
romhacking.net homebrew sections are the obvious next scout.

## snes — slice 7 feed

listings: 32,768 Color Demo, Airwolf '92, Astrohawk, Bioworm, Columns,
DynaMate, Frog Nes, Hysteria, Lotto, MazezaM, Mode 7 Interactive Demo,
Pacman, Pong, Rockfall, Shoot, Sidmania, Snake Blaster, Tic Tac Toe,
Zophar's Domain 2 Year Anniversary Demo (Vega).

candidates (verify readme terms + mapper/header before use):
- Tic Tac Toe — source included, plus a color-picker rom with source.
  best first check: source archive usually carries terms.
- MazezaM — design/levels Malcolm Tyrrell, GPL lineage on other ports;
  snes version may be Ventzislav Tzvetkov's (2004–2006) or Alekmaul's
  later Challenge. which rom zophar hosts decides terms; verify archive.
- 32,768 Color Demo, Mode 7 Interactive Demo — original test demos,
  exactly slice-7-shaped (palette/mode 7 exercise), authorship to pin.
- Astrohawk, Bioworm, DynaMate, Hysteria, Lotto, Shoot, Snake Blaster,
  Pong — original or generic-mechanic homebrew; music/assets unverified.
- Zophar's Domain 2 Year Anniversary Demo (Vega) — author named,
  scene demo; terms unverified.

exclude:
- Sidmania — reportedly 180 c64 music titles; that is other composers'
  copyrighted music in bulk. exclude regardless of code authorship.
- Pacman — graphics match the original per listing; ripped-asset clone.
- Columns, Frog Nes (Frogger), Rockfall (Dig Dug) — clones; listing
  gives no asset provenance. exclude until asset/music check passes,
  which for Frogger/Dig Dug likenesses it likely won't.
- Airwolf '92 — tv property name/theme risk; Space Invaders mechanic is
  generic but branding is not. exclude unless archive proves original
  assets and no theme music.

format notes: expect lorom/hirom homebrew, possible copier headers
(512-byte) to strip/refuse by name; no enhancement chips expected —
anything declaring one is a named refusal in slice 7, which is itself
useful test evidence.

## gb/gbc — slice 8 feed

32 listings, gb and gbc mixed on one page. clean-with-evidence:
- Sqrxz (Icarus Productions, 1999, gbc+gb) — author text: freeware,
  distribute unmodified with documentation, explicitly not public
  domain. bundle only with SQRXZ.TXT, unmodified. exercises gbc color
  (512 tiles) with dmg fallback — ideal slice-8 candidate.

candidates: Diagnostics Rom (emulator test set — highest test value if
terms check out), Drymouth, GB Lander (color), Horrible Demon 3,
The Horrible Demon (cgb rpg), Iron Hike, Jumpman 86 (gbc wip),
Mainblow, Marcbla 3d, Moon Fighter, Mr. Dig, Pocket Enigma, Shutdown,
Skoardy, Sokoban, Tic-Tac-Toe, They Came From Outer Space (sgb support
— declared-absent path), Blem! (joke rom), Talking Clock (emulator-
specific, low value).

exclude: Ultima III port, Q*Bert duplicate, Yar's Revenge port,
Jet Pak DX clone (x2 incl. translation), Megamania port, Hungry are
the Dead (House of the Dead demo), Paragon 5 Album (music rights
unknown), Pocket Emulation's Collections #1/#2 (bulk collections,
per-title provenance impossible — same shape as commercial collections
for our bar), Vila Caldan (port of author's own pc game — actually
candidate if terms verify; listed here only as port-shaped caution).

format notes: check mbc type per candidate against slice-8 scope
(mbc5 in, others declared real-or-absent); gbc-only vs dmg-compat flag
in header decides which mode each rom tests. nintendo logo bytes in
old homebrew headers are a known redistribution wart — pack already
zeroes logo in fixtures; bundled third-party roms stay unmodified, so
logo presence is a per-title note, not an edit.

## gba — slice 9 feed

74 listings, the deepest bench. many source-included demos (author
source links beside roms): #GBADev Promo, A-Fire, ConsoleDev
(Guano_99), DARIO, Experimental Raytracing (Guano_99), F-F-F-Fire!,
Fitzy, Fruit Land (full source), GBA 3D Demo 1b (Eloist, source),
GBA Stars, GBA-Mas, Golden Arms (MIC), How to make the GBA lag (MIC),
JumpKicking Demo (source), Mode 5 Demo, Palette rotation, Plasma,
Pong Unadvanced (source), Puzzle Demo (full c source), Simple Demo,
Supersnake (source), WinPuzzle (source), X-Fade (MIC).

candidates: the source-included set above (terms in archives to
verify), plus Uranus / Uranus 2 / Uranus Zero / EV (ZoneGN/Adriano
Baglio — author kept them freeware, refused a publishing buyout to
keep them free; strong intent evidence, formal terms still to pin),
Panic At Work, Park Paradise, Astrohawk Advance (real-hardware
tested), BGDemo (mode 5), Keys (Nokturn, input test), DScan
(scanline test), Kerniggle, No Drop, Wizards, Around the World,
AgentQ, Copperbars, kunterbunt, Maze, Mode03d, RobDemo, Subbies
Place, Turkey Demo, Wiggles 2001, C64ish (check pic provenance),
Chaos (x2, check), Christmas Advance (snake remake, generic),
AGB_Rogue (rogue lineage licensing to check), Asteroids (clone,
asset check).

exclude: Aladdin remake, Blues Brothers, Bobble Tris (borrowed
Puzzle Bobble graphics, stated), BombOAMan (Bomberman), Britney
Advance (photos), Chrono Trigger Demo, Crayon Battles (borrowed
graphics, stated), Diamond Mine (based on shockwave game),
El-Hazard total conversion, Jumping Jack remake, Magical Chase
remake, Mosaic Demo + Rinen Heat (hentai imagery, asset provenance),
Pikachu ga Pokéboru, Super Fighter (commercial game promo),
Tet*is Advance + Vitamins (Tetris/Dr. Mario clones, asset/music
check required), Future Quest Battle Demo (chrono-esque, check).

format notes: gba roms need header/logo handling decision in slice 9
(no bios bytes; logo check is bios behavior — declared), backup type
detection (sram/flash/eeprom strings) per candidate; demos mostly
no-save, Uranus series likely sram/flash — good handshake exercise.

## genesis — classics

27 listings. clean-with-evidence:
- Zero Tolerance (Technopop) — deemed publicly distributable by
  Technopop provided rom unmodified, per listing. verify the
  original statement before bundling; unmodified-only term fits pack.

candidates: Censor demos (scene, check music), Eidolon's Inn
Commercial, Favio's Color Bar, Flavio's GYM Player + Raster Effects
Test, Gamesite Racing, Happy Bug Day 2000, Jump 'N' Run 64k/128k,
Mine Demo, Moonbase, Ooga Booga (fm music, author original claim),
Pong Demo, Road Wars 2000, Ultimate Tetris (full source; tetris
asset check), SegGala (galaga clone, asset check), Berzerk (clone,
asset check).

exclude: Bastard!! port demo, Beyond Zero Tolerance (unreleased
commercial beta — not the same as Zero Tolerance's release),
Hardwired (became commercial Red Zone), Magical Christmas Demo
(ripped Santa picture, stated), Music Test 1.10b (57 Madonna songs),
Neozeed's Color Demo (photo provenance), Censor 3D Demo (c64 pics).

## neo geo pocket — classics

14 listings. candidates: Asteroids clone, Fractal Demo, Invader,
Jeff's Clock Test, Maze Demo, Mines, Napalm Demo, Snake Demo,
Solitaire, Thieves. Menu v1.2 bundles ten homebrews — per-title
provenance needed, prefer individual roms. exclude: Pac Man,
Space Invaders (clones, asset check), Squall Demo (Final Fantasy
VIII picture).

## pc engine — classics

6 listings. candidates: CubMan, FireTag. Eaggy's Little Demo has a
Bonk theme (asset check), Jamanoid is an Arkanoid clone (asset
check). exclude: Dracula XX title-screen demo, Super Fighter Demo
(commercial promo pictures).

## virtual boy — classics

1 listing: Super Fighter Demo (KR155E/Death Adder per other sources)
— commercial-game promo content; candidate only if archive terms and
picture provenance check out. thin bench; vb slice needs another
source regardless.

## chip-8 — already landed core

2 packs (chip-8 games pack, super chip games pack) claimed public
domain. our pack already carries Timendus suite (GPL-3.0, source
included) which is stronger evidence. these packs are candidate
only after per-game provenance; super chip titles also exceed the
vip quirk profile scope — declared-absent evidence at best.

## recommended order

1. snes: Tic Tac Toe (source+terms), MazezaM (identify version),
   32,768 Color Demo, Mode 7 Interactive Demo — readme reads first.
2. gbc: Sqrxz (clean now, with its txt), Diagnostics Rom terms.
3. gba: source-included demos + Uranus Zero EV; pin ZoneGN terms.
4. genesis: Zero Tolerance statement verification.
5. sms/gg/atari/c64/ws: scout pdroms.de / romhacking.net when
   those slices approach; zophar has nothing for them.
