#!/usr/bin/env node
/**
 * Draws the icons of the program from the sign of Posterrama. Only needed when that changes:
 *   node desktop/scripts/make-icons.js
 */
const fs = require('fs');
const path = require('path');
const sharp = require('../../node_modules/sharp');

const sign = fs.readFileSync(path.join(__dirname, '../../public/icons/posterrama-icon.svg'));
const to = name => path.join(__dirname, '..', 'assets', name);

/** The sign in one colour: the ring, the stem and the dot, thick enough for a few pixels */
const outline = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <g fill="none" stroke="#000" stroke-width="56">
    <circle cx="278" cy="196" r="154"/>
    <path d="M124 196V498"/>
  </g>
  <circle cx="278" cy="196" r="62"/>
</svg>`);

const draw = (svg, size) => sharp(svg, { density: 300 }).resize(size, size).png();

(async () => {
    await draw(sign, 1024).toFile(to('icon.png'));
    // macOS leaves room around the tile
    const edge = 100;
    await sharp(await draw(sign, 1024 - 2 * edge).toBuffer())
        .extend({
            top: edge,
            bottom: edge,
            left: edge,
            right: edge,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toFile(to('icon-mac.png'));
    // The name tells macOS to colour it like the rest of the menu bar
    for (const [name, size] of /** @type {Array<[string, number]>} */ ([
        ['trayTemplate.png', 18],
        ['trayTemplate@2x.png', 36],
    ]))
        await draw(outline, size).toFile(to(name));
    for (const [name, size] of /** @type {Array<[string, number]>} */ ([
        ['tray.png', 16],
        ['tray@1.25x.png', 20],
        ['tray@1.5x.png', 24],
        ['tray@2x.png', 32],
    ]))
        await draw(sign, size).toFile(to(name));
})();
