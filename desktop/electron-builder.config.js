/**
 * How the program is packed. Without any secret it is built unsigned; see README.md for what turns
 * signing on.
 */
const fs = require('fs');
const path = require('path');
const { Arch } = require('electron-builder');
const { missingParts } = require('./scripts/packed-server');
const { version } = require('../package.json');

const { env } = process;
const signedMac = !!env.CSC_LINK;
const notarised = signedMac && !!(env.APPLE_API_KEY || env.APPLE_ID);
const signedWindows = !!env.AZURE_SIGNING_ACCOUNT;

/**
 * Adds the server, which stays outside the packed file: it is a program of its own, with compiled
 * parts. Not with extraResources: that leaves out node_modules without a word. The program for both
 * kinds of Mac is made of two others, which do without: comparing all those files takes minutes.
 */
function addServer({ appOutDir, arch, electronPlatformName, packager }) {
    const isMac = electronPlatformName === 'darwin';
    if (isMac && Arch[arch] !== 'universal') return;
    const from = path.join(__dirname, 'dist', 'server');
    if (fs.readFileSync(path.join(from, '.for'), 'utf8') !== electronPlatformName)
        throw new Error('dist/server is for another system: run scripts/prepare-server.js first');
    const resources = isMac
        ? path.join(appOutDir, `${packager.appInfo.productFilename}.app/Contents/Resources`)
        : path.join(appOutDir, 'resources');
    fs.cpSync(from, path.join(resources, 'server'), {
        recursive: true,
        mode: fs.constants.COPYFILE_FICLONE,
    });
    const missing = missingParts(path.join(resources, 'server'), electronPlatformName);
    if (missing.length)
        throw new Error(`The server in the program is not complete: ${missing.join(', ')}`);
}

module.exports = {
    afterPack: addServer,
    appId: 'app.posterrama.desktop',
    productName: 'Posterrama',
    copyright: 'Posterrama Team, GPL-3.0-or-later',
    // Elsewhere when this folder is in iCloud: that marks files in a way that macOS refuses to sign
    directories: { output: env.POSTERRAMA_BUILD_DIR || 'dist/out', buildResources: 'assets' },
    // The version of Posterrama itself. The program has to know whether macOS lets it update.
    extraMetadata: { version, posterrama: { signed: signedMac } },
    files: [
        'src/**/*',
        'assets/*.png',
        '!assets/icon-mac.png',
        { from: '../public/fonts', to: 'src/pages/fonts' },
    ],
    extraResources: [{ from: '../LICENSE', to: 'LICENSE' }],
    asar: true,
    // The program itself is in English
    electronLanguages: ['en'],
    asarUnpack: ['src/take-over.js'],
    npmRebuild: false,
    electronFuses: {
        // The server runs in the Node.js of the program
        runAsNode: true,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableCookieEncryption: false,
        onlyLoadAppFromAsar: true,
        enableEmbeddedAsarIntegrityValidation: true,
    },
    // Where a newer version is looked for. Nothing is published from here.
    publish: { provider: 'github', owner: 'Posterrama', repo: 'posterrama' },
    artifactName: 'Posterrama-${version}-${os}.${ext}',

    mac: {
        category: 'public.app-category.entertainment',
        icon: 'assets/icon-mac.png',
        target: [
            { target: 'dmg', arch: 'universal' },
            // What an update of a signed program is made of. Up to version 5.0.0 a server takes the first
            // zip of a release for its own update, so never put one there while those are around.
            ...(signedMac ? [{ target: 'zip', arch: 'universal' }] : []),
        ],
        // Without a certificate only the signature that a Mac with Apple silicon asks for
        ...(signedMac ? {} : { identity: '-' }),
        hardenedRuntime: signedMac,
        gatekeeperAssess: false,
        entitlements: 'assets/entitlements.mac.plist',
        entitlementsInherit: 'assets/entitlements.mac.plist',
        notarize: notarised,
        extendInfo: {
            // Only an icon in the menu bar
            LSUIElement: true,
            NSLocalNetworkUsageDescription:
                'Posterrama fetches your posters from the media server in your home, and shows them on your TVs.',
        },
    },
    dmg: {
        title: 'Posterrama',
        contents: [
            { x: 150, y: 190 },
            { x: 390, y: 190, type: 'link', path: '/Applications' },
        ],
        window: { width: 540, height: 380 },
    },

    win: {
        icon: 'assets/icon.png',
        target: [{ target: 'nsis', arch: 'x64' }],
        ...(signedWindows && {
            azureSignOptions: {
                publisherName: env.AZURE_SIGNING_PUBLISHER,
                endpoint: env.AZURE_SIGNING_ENDPOINT,
                codeSigningAccountName: env.AZURE_SIGNING_ACCOUNT,
                certificateProfileName: env.AZURE_SIGNING_PROFILE,
            },
        }),
    },
    // The usual maker of installers does not run on a Mac with Apple silicon. On Windows it does.
    ...(process.platform === 'darwin' && { toolsets: { nsis: '1.2.1' } }),
    nsis: {
        // For this user only: no password of an administrator, and an update asks nothing
        oneClick: true,
        perMachine: false,
        runAfterFinish: true,
        createDesktopShortcut: false,
        deleteAppDataOnUninstall: false,
    },
};
