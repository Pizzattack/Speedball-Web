# Speedball Web (PWA)

Fancy a game of Speedball 1 (Amiga/Atari ST version) locally on a touchscreen, without having to set up an emulator?

This free, ad-free, no-BS project is an installable HTML5 player (PWA) that runs an Amiga floppy disk image of *Speedball* inside a small Amiga emulator written in JavaScript (68000 CPU, blitter, copper, Paula, virtual floppy drive). The image is read locally, then stored in your browser. Personal, unofficial project, with no connection to the rights holders.

For copyright reasons, you must provide your own floppy disk image (`.adf`, v1.10a, [cr QTX][v SystemZ v5.0]) from emulation sites such as: [PlanetEmu](https://www.planetemu.net/rom/commodore-amiga-games-adf/speedball-v1-10a-1988-11-02-image-works-cr-qtx-a3)

![Screenshot](./screenshots/screenshot0.png)
![Screenshot](./screenshots/screenshot1.png)
![Screenshot](./screenshots/screenshot2.png)

## How to use
1. Open the published page (GitHub Pages) in Safari / Chrome.
https://pizzattack.github.io/Speedball-Web/ 
2. **Import my ADF…** → choose your file. It is checked, then stored.
3. **Play.** The built-in help (**?** button) summarizes the controls.
4. *(Recommended)* Install the app: Safari → Share → **Add to Home Screen**; Chrome/Edge → **Install** button. It then works offline.

## Features
Floating joystick and FIRE button under your thumbs, virtual keyboard and mouse, quick save/load of the full state (stored in the browser), stereo sound ("media" mode by default to get around the iOS silent switch), PixiJS rendering with a Canvas 2D fallback.

## Known limitations
- Only the Speedball v1.10a version is recognized; 1-player mode only; the game's own save-to-floppy feature is not supported (use 💾/📂).
- Not tested on every game screen (demo, some arenas…).

## Files
`index.html`, `main.js` (interface), `amiga.js` (Amiga hardware), `m68k.js` (CPU), `adfload.js` (ADF reader), `sw.js` + `manifest.webmanifest` (PWA), icons, `pixi.min.js` (PixiJS, MIT).

## Credits

Decompilation, emulation and UI put together with the help of Claude (free plan).
