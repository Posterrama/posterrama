#!/usr/bin/env node

/**
 * Generate every Posterrama icon from one SVG source.
 *
 * The SVG has rounded corners. The favicon and logos keep them. The app icons are filled to the
 * edges, because phones and tablets cut their own shape out of an icon.
 */

const fs = require('fs-extra');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');
const SOURCE_SVG = path.join(ROOT, 'public/icons/posterrama-icon.svg');
const BACKGROUND = '#141026';

const APP_ICON_SIZES = [72, 96, 128, 144, 152, 192, 384, 512];
const FAVICON_PNG_SIZES = [16, 32];
const FAVICON_ICO_SIZES = [16, 32, 48, 64, 128];

function render(svg, size, { fill = false } = {}) {
    const image = sharp(svg, { density: 300 }).resize(size, size);
    if (fill) image.flatten({ background: BACKGROUND });
    return image.png({ compressionLevel: 9 }).toBuffer();
}

/** An .ico file is a small header, one directory entry per size, and then the PNG files. */
function toIco(images) {
    const header = Buffer.alloc(6 + images.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    images.forEach(({ size, png }, index) => {
        const entry = 6 + index * 16;
        header.writeUInt8(size % 256, entry);
        header.writeUInt8(size % 256, entry + 1);
        header.writeUInt16LE(1, entry + 4);
        header.writeUInt16LE(32, entry + 6);
        header.writeUInt32LE(png.length, entry + 8);
        header.writeUInt32LE(offset, entry + 12);
        offset += png.length;
    });
    return Buffer.concat([header, ...images.map(image => image.png)]);
}

async function write(file, data) {
    await fs.outputFile(path.join(ROOT, file), data);
    console.log(`✅ ${file} (${(data.length / 1024).toFixed(1)}KB)`);
}

async function generateIcons() {
    const svg = await fs.readFile(SOURCE_SVG);

    for (const size of APP_ICON_SIZES) {
        await write(
            `public/icons/icon-${size}x${size}.png`,
            await render(svg, size, { fill: true })
        );
    }
    for (const size of FAVICON_PNG_SIZES) {
        await write(`public/icons/icon-${size}x${size}.png`, await render(svg, size));
    }

    const ico = [];
    for (const size of FAVICON_ICO_SIZES) ico.push({ size, png: await render(svg, size) });
    await write('public/favicon.ico', toIco(ico));
    // For services that look there without reading the page
    await write('website/favicon.ico', toIco(ico));

    await write('public/logo.png', await render(svg, 512));
    await write('website/img/icon.svg', svg);
    await write('website/img/logo.png', await render(svg, 112));
    await write('website/img/icon-192.png', await render(svg, 192, { fill: true }));
}

generateIcons().catch(error => {
    console.error('❌ Icon generation failed:', error);
    process.exit(1);
});
