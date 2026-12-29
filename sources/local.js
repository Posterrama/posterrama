const crypto = require('crypto');
const path = require('path');
const fs = require('fs-extra');
const chokidar = require('chokidar');
const { EventEmitter } = require('events');
const mimeTypes = require('mime-types');
const { detectExtension, PLAYABLE_VIDEOS } = require('../utils/file-signature');
const AdmZip = require('adm-zip');
const { titleFromName } = require('../utils/file-title');
const logger = require('../utils/logger');

const PICTURES = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];

/**
 * Local Directory Source Adapter
 * Provides media from local file system with metadata management and posterpack generation
 */
class LocalDirectorySource {
    constructor(config) {
        // Accept either the full app config or the localDirectory sub-config
        const ld = (config && config.localDirectory) || config || {};
        this.config = { localDirectory: ld };
        // Fixed default: use <install>/media when not explicitly set
        this.rootPath = ld.rootPath || path.resolve(process.cwd(), 'media');
        this.watchDirectories = Array.isArray(ld.watchDirectories) ? ld.watchDirectories : [];
        // Gate automatic ZIP importing (default: off)
        this.autoImportPosterpacks = ld.autoImportPosterpacks === true;
        // Consolidated list of absolute root directories to use
        this.rootPaths = [this.rootPath, ...this.watchDirectories]
            .filter(Boolean)
            .map(p => path.resolve(p));
        this.enabled = !!ld.enabled;
        this.scanInterval = ld.scanInterval ?? 300;
        this.maxFileSize = ld.maxFileSize ?? 104857600; // 100MB
        this.supportedFormats = ld.supportedFormats || [...PICTURES, ...PLAYABLE_VIDEOS, 'zip'];
        // Settings of an older version can have a list that knows only some of the videos
        if (this.supportedFormats.includes('mp4'))
            this.supportedFormats = [...new Set([...this.supportedFormats, ...PLAYABLE_VIDEOS])];

        // File system watcher
        this.watcher = null;

        // Lightweight event hub for server integration (playlist refresh, UI updates)
        // Consumers can subscribe to: 'media-changed', 'posterpacks-changed', 'file-added',
        // 'file-removed', 'file-changed'
        this.events = new EventEmitter();

        // In-memory cache for file metadata
        this.indexCache = new Map();
        this.lastScanTime = null;
        // Folders that cannot be written to, which is told once
        this.readOnlyFolders = new Set();
        // Roots that had our folders in them, see getRootsAway()
        this.knownRoots = new Set();
        // See draw()
        this.drawSeed = '';
        this.drawnTypes = new Set();

        // Metrics tracking
        this.metrics = {
            totalFiles: 0,
            totalSize: 0,
            lastScan: null,
            errors: 0,
            posterpacks: 0,
        };

        // Directory structure (zip-only semantics: no separate posterpacks/clearlogos dirs)
        this.directories = {
            posters: 'posters',
            backgrounds: 'backgrounds',
            motion: 'motion',
            complete: 'complete',
            system: '.posterrama',
        };

        // Error handling
        this.errorHandler = {
            count: 0,
            lastError: null,
            maxErrors: 5,
        };

        logger.info('LocalDirectorySource initialized', {
            enabled: this.enabled,
            rootPath: this.rootPath,
            scanInterval: this.scanInterval,
            autoImportPosterpacks: this.autoImportPosterpacks,
        });
    }

    /**
     * Helper: test if a filepath is inside one of the "complete" export directories
     */
    isInCompleteExport(filePath) {
        try {
            const p = path.resolve(filePath);
            return this.rootPaths.some(base => {
                const completeDir = path.resolve(base, this.directories.complete);
                return (p + path.sep).startsWith(completeDir + path.sep) || p === completeDir;
            });
        } catch (_) {
            return false;
        }
    }

    /**
     * Helper: test if a filepath is specifically inside complete/manual (user-provided posterpacks)
     * Generated packs from Plex/Jellyfin must NOT be auto-imported to posters/backgrounds.
     */
    isInManualPosterpack(filePath) {
        try {
            const p = path.resolve(filePath);
            return this.rootPaths.some(base => {
                const manualDir = path.resolve(base, this.directories.complete, 'manual');
                return (p + path.sep).startsWith(manualDir + path.sep) || p === manualDir;
            });
        } catch (_) {
            return false;
        }
    }

    /**
     * Helper: test if a filepath is inside the configured motion directory.
     * Motion posterpacks live under <root>/motion as ZIP files.
     */
    isInMotionDirectory(filePath) {
        try {
            const p = path.resolve(filePath);
            return this.rootPaths.some(base => {
                const motionDir = path.resolve(base, this.directories.motion);
                return (p + path.sep).startsWith(motionDir + path.sep) || p === motionDir;
            });
        } catch (_) {
            return false;
        }
    }

    /**
     * Import all posterpack ZIPs from complete/*-export and manual folders into posters/backgrounds
     * Best-effort and idempotent: skips if destination files already exist.
     */
    async importPosterpacks(options = {}) {
        // ZIP-only semantics: do not extract. Optionally copy generated ZIPs into complete/manual.
        const { includeGenerated = false } = options;
        let copied = 0;
        for (const base of this.rootPaths) {
            const completeRoot = path.join(base, this.directories.complete);
            const manualDir = path.join(completeRoot, 'manual');
            try {
                await fs.ensureDir(manualDir);
            } catch (e) {
                logger.warn(`LocalDirectorySource: Failed to ensure manual dir: ${e?.message}`);
            }
            if (includeGenerated) {
                for (const sub of [
                    'plex-export',
                    // new name (preferred)
                    'jellyfin-emby-export',
                    // backward-compat for older installs
                    'jellyfin-export',
                    'tmdb-export',
                    'romm-export',
                ]) {
                    const dir = path.join(completeRoot, sub);
                    const exists = await fs.pathExists(dir);
                    if (!exists) continue;
                    let entries = [];
                    try {
                        entries = await fs.readdir(dir, { withFileTypes: true });
                    } catch (e) {
                        logger.debug(`LocalDirectorySource: Failed to read ${dir}: ${e?.message}`);
                    }
                    for (const ent of entries) {
                        if (!ent.isFile()) continue;
                        if (!/\.zip$/i.test(ent.name)) continue;
                        const src = path.join(dir, ent.name);
                        const dst = path.join(manualDir, ent.name);
                        try {
                            const existsDst = await fs.pathExists(dst);
                            if (!existsDst) {
                                await fs.copy(src, dst);
                                copied++;
                            }
                        } catch (e) {
                            logger.warn(
                                `LocalDirectorySource: Failed to copy ${src} → ${dst}: ${e?.message}`
                            );
                        }
                    }
                }
            }
        }
        if (copied > 0) {
            this.metrics.posterpacks += copied;
            logger.info(
                `LocalDirectorySource: Copied ${copied} posterpack ZIP(s) into complete/manual`
            );
        }
        return copied;
    }

    /**
     * Process a single posterpack ZIP and extract poster/background and metadata
     * Returns true if at least one asset was imported, false otherwise
     */
    // Deprecated: no longer extracts posterpack ZIPs; kept for backward compatibility
    async processPosterpackZip(_zipFilePath, _options = {}) {
        return false;
    }

    /**
     * Standard source adapter interface - fetch media items
     * @param {Array} _libraryNames - Library names (unused for local)
     * @param {string} type - Media type (poster, background, motion)
     * @param {number} count - Maximum number of items to return
     * @returns {Promise<Array>} Array of media items
     */
    async fetchMedia(_libraryNames = [], type = 'poster', count = 50) {
        if (!this.enabled) {
            logger.debug('LocalDirectorySource: Disabled, returning empty array');
            return [];
        }

        try {
            // Motion movie posterpacks are ZIP-based under motion/*.zip, with metadata explicitly
            // marking them as motion packs. Folder packs are a backward-compat fallback.
            if (type === 'motion') {
                let zipFiles = [];
                try {
                    zipFiles = await this.scanMotionZipPosterpacks();
                } catch (e) {
                    logger.warn(
                        `LocalDirectorySource: Failed to scan ZIP motion posterpacks: ${e?.message}`
                    );
                }

                // Folder-based motion packs under motion/<Movie Name>/... only count without ZIP packs
                const packs = zipFiles.length
                    ? zipFiles.map(f => this.createMotionZipPosterpackMediaItem(f))
                    : (await this.scanMotionPosterpacks()).map(p =>
                          this.createMotionPosterpackMediaItem(p)
                      );
                const videos = await this.scanLooseVideos();
                const items = [...packs, ...videos].slice(0, count);
                this.updateMetrics();
                logger.debug(
                    `LocalDirectorySource: Returned ${items.length} items for type motion (${packs.length} packs, ${videos.length} videos)`
                );
                return items;
            }

            // Determine target directory based on type
            const targetDirectory = this.getDirectoryForType(type);
            if (!targetDirectory) {
                logger.warn(`LocalDirectorySource: Unknown media type: ${type}`);
                return [];
            }

            // Scan directory for native files (images/videos)
            const files = (await this.scanDirectory(targetDirectory)).filter(
                // A video is no poster: those belong in the motion folder
                ({ extension }) => !PLAYABLE_VIDEOS.includes(extension)
            );

            // Augment with ZIP-based poster/background assets from complete/* without extraction
            if (type === 'poster' || type === 'background') {
                try {
                    const zipFiles = await this.scanZipPosterpacks(type);
                    files.push(...zipFiles);
                } catch (e) {
                    logger.warn(
                        `LocalDirectorySource: Failed to scan ZIP posterpacks for ${type}: ${e?.message}`
                    );
                }
            }

            // Process files and create media items
            const mediaItems = await this.processFiles(this.draw(files, type, count), count);

            // Update metrics
            this.updateMetrics();

            logger.debug(
                `LocalDirectorySource: Returned ${mediaItems.length} items for type ${type}`
            );
            return mediaItems;
        } catch (error) {
            await this.handleError('fetchMedia', error);
            return [];
        }
    }

    /**
     * With more files than are shown, choose other ones every time. A poster and a background with
     * the same name have the same place in the draw, so that they stay together.
     * @param {Array<{name: string}>} files
     * @param {string} type - Media type
     * @param {number} count - Number of files that are shown
     */
    draw(files, type, count) {
        if (files.length <= count) return files;
        if (!this.drawSeed || this.drawnTypes.has(type)) {
            this.drawSeed = crypto.randomUUID();
            this.drawnTypes.clear();
        }
        this.drawnTypes.add(type);
        const places = new Map(
            files.map(file => {
                const name = path.parse(file.name).name.toLowerCase();
                const hash = crypto.createHash('sha256').update(this.drawSeed + name);
                return [file, hash.digest('hex')];
            })
        );
        return [...files].sort((a, b) => (String(places.get(a)) < String(places.get(b)) ? -1 : 1));
    }

    /**
     * Folders that were there before and are not now, such as those on a network drive that is
     * away. What is left of them looks like an empty folder.
     * @returns {Promise<string[]>}
     */
    async getRootsAway() {
        const away = [];
        for (const root of this.rootPaths) {
            const names = await fs.readdir(root).catch(() => /** @type {string[]} */ ([]));
            if (Object.values(this.directories).some(name => names.includes(name)))
                this.knownRoots.add(root);
            else if (this.knownRoots.has(root)) away.push(root);
        }
        return away;
    }

    /**
     * Get directory name for media type
     * @param {string} type - Media type
     * @returns {string} Directory name
     */
    getDirectoryForType(type) {
        const typeMap = {
            poster: this.directories.posters,
            background: this.directories.backgrounds,
            motion: this.directories.motion,
            wallart: this.directories.posters, // Wallart uses posters
            cinema: this.directories.posters, // Cinema can use posters or motion
            screensaver: this.directories.backgrounds,
        };

        return typeMap[type];
    }

    /**
     * Videos that lie in the motion folder as they are, without a posterpack around them. A picture
     * with the same name beside it, or among the posters, is the still.
     * @returns {Promise<Array>} Media items, for cinema only
     */
    async scanLooseVideos() {
        const files = await this.scanDirectory(this.directories.motion);
        const videos = files.filter(({ extension }) => PLAYABLE_VIDEOS.includes(extension));
        if (!videos.length) return [];
        const stills = new Map();
        for (const file of [...files, ...(await this.scanDirectory(this.directories.posters))]) {
            const name = path.parse(file.name).name.toLowerCase();
            if (PICTURES.includes(file.extension) && !stills.has(name)) stills.set(name, file);
        }
        const address = file =>
            `/local-media/${[file.directory, file.name].map(encodeURIComponent).join('/')}`;
        const items = [];
        for (const file of videos) {
            const { title, year } = await this.loadOrCreateMetadata(file);
            const still = stills.get(path.parse(file.name).name.toLowerCase());
            const posterUrl = still ? address(still) : null;
            items.push({
                title,
                year,
                poster: posterUrl,
                posterUrl,
                motionPosterUrl: address(file),
                isMotionPoster: true,
                type: 'motion',
                source: 'local',
                sourceId: `motion-file-${file.name}`,
                key: `motion-file-${file.name}`,
                usage: { cinema: true, wallart: false, screensaver: false },
                localPath: file.path,
                directory: this.directories.motion,
                extension: file.extension,
            });
        }
        return items;
    }

    /**
     * Scan directory for supported files
     * @param {string} directoryName - Name of directory to scan
     * @returns {Promise<Array>} Array of file objects
     */
    async scanDirectory(directoryName) {
        const allFiles = [];
        for (const base of this.rootPaths) {
            const targetPath = path.join(base, directoryName);
            if (!(await fs.pathExists(targetPath))) {
                logger.debug(`LocalDirectorySource: Directory does not exist: ${targetPath}`);
                continue;
            }
            try {
                const files = await fs.readdir(targetPath, { withFileTypes: true });
                for (const file of files) {
                    // Hidden files are never served, such as the '._Name.jpg' of a Mac
                    if (file.isFile() && !file.name.startsWith('.')) {
                        const filePath = path.join(targetPath, file.name);
                        const ext = path.extname(file.name).toLowerCase().slice(1);
                        if (this.supportedFormats.includes(ext)) {
                            const stats = await fs.stat(filePath);
                            if (stats.size <= this.maxFileSize) {
                                allFiles.push({
                                    name: file.name,
                                    path: filePath,
                                    size: stats.size,
                                    modified: stats.mtime,
                                    extension: ext,
                                    directory: directoryName,
                                });
                            } else {
                                logger.warn(
                                    `LocalDirectorySource: File too large: ${file.name} (${stats.size} bytes)`
                                );
                            }
                        }
                    }
                }
            } catch (error) {
                logger.error(
                    `LocalDirectorySource: Error scanning directory ${targetPath}:`,
                    error
                );
            }
        }
        logger.debug(
            `LocalDirectorySource: Found ${allFiles.length} valid files in ${directoryName} across ${this.rootPaths.length} roots`
        );
        return allFiles;
    }

    /**
     * Scan for motion posterpacks in motion/<Movie Name>/ folders.
     * Each folder can contain:
     * - motion.(mp4|webm|m4v|mov|mkv|avi)
     * - poster.(jpg|jpeg|png|webp) or thumbnail.(jpg|jpeg|png|webp) (optional)
     * - background.(jpg|jpeg|png|webp) (optional)
     * - metadata.json (optional, posterpack-style)
     */
    async scanMotionPosterpacks() {
        const results = [];
        const videoExts = ['mp4', 'webm', 'm4v', 'mov', 'mkv', 'avi'];
        const imageExts = ['jpg', 'jpeg', 'png', 'webp'];

        for (const base of this.rootPaths) {
            const motionRoot = path.join(base, this.directories.motion);
            if (!(await fs.pathExists(motionRoot))) continue;

            let entries = [];
            try {
                entries = await fs.readdir(motionRoot, { withFileTypes: true });
            } catch (e) {
                logger.debug(
                    `LocalDirectorySource: Failed to read motion directory ${motionRoot}: ${e?.message}`
                );
                continue;
            }

            for (const ent of entries) {
                if (!ent.isDirectory()) continue;
                if (ent.name === this.directories.system) continue;

                const packDir = path.join(motionRoot, ent.name);
                let packEntries = [];
                try {
                    packEntries = await fs.readdir(packDir, { withFileTypes: true });
                } catch (_) {
                    continue;
                }

                const fileNames = packEntries.filter(e => e.isFile()).map(e => e.name);

                const findFirstByNames = (baseNames, exts) => {
                    for (const bn of baseNames) {
                        for (const ext of exts) {
                            const re = new RegExp(`^${bn}\\.${ext}$`, 'i');
                            const candidate = fileNames.find(n => re.test(n));
                            if (candidate) return candidate;
                        }
                    }
                    return null;
                };

                const motionName = findFirstByNames(['motion', 'poster'], videoExts);
                if (!motionName) continue;

                const posterName = findFirstByNames(['poster'], imageExts);
                const thumbnailName =
                    findFirstByNames(['thumb', 'thumbnail'], imageExts) || posterName;
                const backgroundName = findFirstByNames(['background', 'backdrop'], imageExts);

                const metadataPath = path.join(packDir, 'metadata.json');
                let metadata = null;
                try {
                    if (await fs.pathExists(metadataPath)) {
                        metadata = await fs.readJson(metadataPath).catch(() => null);
                    }
                } catch (_) {
                    metadata = null;
                }

                const motionFullPath = path.join(packDir, motionName);
                const st = await fs.stat(motionFullPath).catch(() => null);
                const modified = st?.mtime ? new Date(st.mtime) : new Date();

                results.push({
                    name: ent.name,
                    base,
                    packDir,
                    relativeDir: path.relative(base, packDir).replace(/\\/g, '/'),
                    motionFile: motionName,
                    posterFile: posterName,
                    thumbnailFile: thumbnailName,
                    backgroundFile: backgroundName,
                    metadata,
                    modified,
                });
            }
        }

        // Newest first for deterministic behavior (callers may shuffle later)
        results.sort((a, b) => (b.modified?.getTime?.() || 0) - (a.modified?.getTime?.() || 0));
        return results;
    }

    createMotionPosterpackMediaItem(pack) {
        const meta = pack?.metadata && typeof pack.metadata === 'object' ? pack.metadata : {};
        const title = meta.title || meta.name || meta.originalTitle || pack.name;
        const year = meta.year || meta.releaseYear || meta.releasedYear || null;

        const slugify = s =>
            String(s || '')
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 120);

        const encodedDir = encodeURIComponent(pack.relativeDir);
        const motionPosterUrl = `/local-folderpack?dir=${encodedDir}&entry=motion`;
        const posterUrl = pack.thumbnailFile
            ? `/local-folderpack?dir=${encodedDir}&entry=thumbnail`
            : null;
        const backgroundUrl = pack.backgroundFile
            ? `/local-folderpack?dir=${encodedDir}&entry=background`
            : null;

        return {
            title,
            year,
            // Maintain existing item schema used by clients
            poster: posterUrl,
            posterUrl,
            background: backgroundUrl,
            backgroundUrl,
            motionPosterUrl,
            isMotionPoster: true,
            type: 'motion',
            source: 'local',
            sourceId: meta.sourceId || `local-motion-${slugify(title)}-${year || ''}`,
            key: `local-motion-${slugify(title)}-${year || ''}`,
            metadata: {
                ...meta,
                overview: meta.overview || meta.summary || null,
                tagline: meta.tagline || null,
                genre: meta.genres || meta.genre || [],
            },
            usage: {
                cinema: true,
                wallart: false,
                screensaver: false,
            },
            // Local directory specific fields
            localPath: pack.packDir,
            directory: this.directories.motion,
            extension: 'dir',
        };
    }

    /**
     * Scan complete/manual for posterpack ZIPs that contain the requested entry type
     * Returns synthetic file records representing poster/background items backed by ZIP entries
     * @param {('poster'|'background')} type
     * @returns {Promise<Array<{name:string,path:string,size:number,modified:Date,extension:string,directory:string,type:string}>>}
     */
    /**
     * Helper: Read metadata.json from a ZIP posterpack
     * @param {AdmZip} zip - AdmZip instance
     * @returns {Object|null} Parsed metadata or null if not found/invalid
     */
    readZipMetadata(zip) {
        try {
            const zipEntries = zip.getEntries();
            const metaEntry = zipEntries.find(e => /^metadata\.json$/i.test(e.entryName));
            if (!metaEntry) return null;
            const content = zip.readAsText(metaEntry);
            return JSON.parse(content);
        } catch (e) {
            logger.debug(`LocalDirectorySource: Failed to read ZIP metadata: ${e?.message}`);
            return null;
        }
    }

    /**
     * Determine whether a parsed metadata.json marks a ZIP as a motion movie posterpack.
     * This is intentionally strict so we don't accidentally treat normal posterpacks as motion.
     * @param {any} meta
     * @returns {boolean}
     */
    isMotionZipMetadata(meta) {
        if (!meta || typeof meta !== 'object') return false;
        const packType = String(
            meta.packType || meta.pack || meta.kind || meta.type || ''
        ).toLowerCase();
        const mediaType = String(
            meta.mediaType || meta.media_kind || meta.media || ''
        ).toLowerCase();
        const isMotion =
            meta.isMotionPoster === true ||
            meta.motionPoster === true ||
            packType.includes('motion') ||
            packType === 'motion-movie' ||
            packType === 'motionposter';

        // "movie" is preferred but not strictly required if the metadata is clearly motion.
        const isMovie =
            mediaType === 'movie' || packType.includes('movie') || meta.isMovie === true;
        return Boolean(isMotion && (isMovie || packType.includes('motion')));
    }

    /**
     * Scan motion/ for ZIP-based motion movie posterpacks.
     * A motion ZIP pack must include poster.* + motion.* and must be explicitly flagged in metadata.json.
     *
     * @returns {Promise<Array<{name:string,path:string,size:number,modified:Date,extension:string,directory:string,type:string,zipHas:any,zipMetadata:any}>>}
     */
    async scanMotionZipPosterpacks() {
        const results = [];
        const imageExts = ['jpg', 'jpeg', 'png', 'webp'];
        const videoExts = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'];
        const seen = new Set(); // de-dup by basename

        for (const base of this.rootPaths) {
            const motionRoot = path.join(base, this.directories.motion);
            if (!(await fs.pathExists(motionRoot))) continue;

            let entries = [];
            try {
                entries = await fs.readdir(motionRoot, { withFileTypes: true });
            } catch (e) {
                logger.debug(
                    `LocalDirectorySource: Failed to read motion ZIP directory ${motionRoot}: ${e?.message}`
                );
                continue;
            }

            for (const ent of entries) {
                if (!ent.isFile() || ent.name.startsWith('.')) continue;
                if (!/\.zip$/i.test(ent.name)) continue;
                const baseName = ent.name.replace(/\.zip$/i, '');
                if (seen.has(baseName)) continue;

                const zipFull = path.join(motionRoot, ent.name);
                try {
                    const zip = new AdmZip(zipFull);
                    const zipEntries = zip.getEntries();
                    const has = {
                        poster: false,
                        background: false,
                        thumbnail: false,
                        clearlogo: false,
                        trailer: false,
                        theme: false,
                        motion: false,
                    };

                    for (const ext of imageExts) {
                        const rePoster = new RegExp(`(^|/)poster\\.${ext}$`, 'i');
                        const reBg = new RegExp(`(^|/)background\\.${ext}$`, 'i');
                        const reThumb = new RegExp(`(^|/)(thumb|thumbnail)\\.${ext}$`, 'i');
                        const reClearLogo = new RegExp(`(^|/)clearlogo\\.${ext}$`, 'i');
                        if (zipEntries.some(e => rePoster.test(e.entryName))) has.poster = true;
                        if (zipEntries.some(e => reBg.test(e.entryName))) has.background = true;
                        if (zipEntries.some(e => reThumb.test(e.entryName))) has.thumbnail = true;
                        if (zipEntries.some(e => reClearLogo.test(e.entryName)))
                            has.clearlogo = true;
                    }
                    for (const ext of videoExts) {
                        const reTrailer = new RegExp(`(^|/)trailer\\.${ext}$`, 'i');
                        if (zipEntries.some(e => reTrailer.test(e.entryName))) {
                            has.trailer = true;
                            break;
                        }
                    }
                    for (const ext of videoExts) {
                        const reMotion = new RegExp(`(^|/)motion\\.${ext}$`, 'i');
                        if (zipEntries.some(e => reMotion.test(e.entryName))) {
                            has.motion = true;
                            break;
                        }
                    }
                    const audioExts = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'];
                    for (const ext of audioExts) {
                        const reTheme = new RegExp(`(^|/)theme\\.${ext}$`, 'i');
                        if (zipEntries.some(e => reTheme.test(e.entryName))) {
                            has.theme = true;
                            break;
                        }
                    }

                    const zipMeta = this.readZipMetadata(zip);
                    const isMotion = Boolean(
                        has.poster && has.motion && this.isMotionZipMetadata(zipMeta)
                    );
                    if (!isMotion) continue;

                    const st = await fs.stat(zipFull);
                    results.push({
                        name: ent.name,
                        path: zipFull,
                        size: st.size,
                        modified: st.mtime,
                        extension: 'zip',
                        directory: this.directories.motion,
                        type: 'motion',
                        zipHas: has,
                        zipMetadata: zipMeta,
                    });
                    seen.add(baseName);
                } catch (e) {
                    logger.debug(
                        `LocalDirectorySource: Failed to inspect motion ZIP ${zipFull}: ${e?.message}`
                    );
                }
            }
        }

        results.sort((a, b) => (b.modified?.getTime?.() || 0) - (a.modified?.getTime?.() || 0));
        return results;
    }

    async scanZipPosterpacks(type) {
        const results = [];
        const want = type === 'background' ? 'background' : type === 'motion' ? 'motion' : 'poster';
        const exts = ['jpg', 'jpeg', 'png', 'webp'];
        // Priority order: manual > plex-export > jellyfin-emby-export > tmdb-export > romm-export
        // Keep backward compatibility: jellyfin-export is checked after the new jellyfin-emby-export.
        const subdirs = [
            'manual',
            'plex-export',
            'jellyfin-emby-export',
            'jellyfin-export',
            'tmdb-export',
            'romm-export',
        ];
        const seen = new Set(); // de-dup by basename (without .zip)
        for (const base of this.rootPaths) {
            const completeRoot = path.join(base, this.directories.complete);
            for (const sub of subdirs) {
                const dir = path.join(completeRoot, sub);
                const exists = await fs.pathExists(dir);
                if (!exists) continue;
                let entries = [];
                try {
                    entries = await fs.readdir(dir, { withFileTypes: true });
                } catch (e) {
                    logger.debug(
                        `LocalDirectorySource: Failed to read posterpacks at ${dir}: ${e?.message}`
                    );
                }
                for (const ent of entries) {
                    if (!ent.isFile() || ent.name.startsWith('.')) continue;
                    if (!/\.zip$/i.test(ent.name)) continue;
                    const baseName = ent.name.replace(/\.zip$/i, '');
                    if (seen.has(baseName)) continue; // keep higher-priority one
                    const zipFull = path.join(dir, ent.name);
                    try {
                        const zip = new AdmZip(zipFull);
                        const zipEntries = zip.getEntries();
                        let found = false;
                        const has = {
                            poster: false,
                            background: false,
                            thumbnail: false,
                            clearlogo: false,
                            trailer: false,
                            theme: false,
                            motion: false,
                        };
                        for (const ext of exts) {
                            const rePoster = new RegExp(`(^|/)poster\\.${ext}$`, 'i');
                            const reBg = new RegExp(`(^|/)background\\.${ext}$`, 'i');
                            const reThumb = new RegExp(`(^|/)(thumb|thumbnail)\\.${ext}$`, 'i');
                            const reClearLogo = new RegExp(`(^|/)clearlogo\\.${ext}$`, 'i');
                            if (zipEntries.some(e => rePoster.test(e.entryName))) has.poster = true;
                            if (zipEntries.some(e => reBg.test(e.entryName))) has.background = true;
                            if (zipEntries.some(e => reThumb.test(e.entryName)))
                                has.thumbnail = true;
                            if (zipEntries.some(e => reClearLogo.test(e.entryName)))
                                has.clearlogo = true;
                        }
                        // Check for trailer (video files)
                        const videoExts = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'];
                        for (const ext of videoExts) {
                            const reTrailer = new RegExp(`(^|/)trailer\\.${ext}$`, 'i');
                            if (zipEntries.some(e => reTrailer.test(e.entryName))) {
                                has.trailer = true;
                                break;
                            }
                        }
                        // Check for motion poster video
                        for (const ext of videoExts) {
                            const reMotion = new RegExp(`(^|/)motion\\.${ext}$`, 'i');
                            if (zipEntries.some(e => reMotion.test(e.entryName))) {
                                has.motion = true;
                                break;
                            }
                        }
                        // Check for theme music (audio files)
                        const audioExts = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac'];
                        for (const ext of audioExts) {
                            const reTheme = new RegExp(`(^|/)theme\\.${ext}$`, 'i');
                            if (zipEntries.some(e => reTheme.test(e.entryName))) {
                                has.theme = true;
                                break;
                            }
                        }
                        const st = await fs.stat(zipFull);
                        // Read metadata from ZIP if available
                        const zipMeta = this.readZipMetadata(zip);

                        // Selection criteria
                        if (want === 'motion') {
                            // Motion movie posterpack must include poster + motion and must be explicitly flagged by metadata.
                            found = Boolean(
                                has.poster && has.motion && this.isMotionZipMetadata(zipMeta)
                            );
                        } else {
                            found = has[want];
                        }

                        if (!found) continue;

                        results.push({
                            name: ent.name,
                            path: zipFull,
                            size: st.size,
                            modified: st.mtime,
                            extension: 'zip',
                            directory:
                                want === 'background'
                                    ? 'backgrounds'
                                    : want === 'motion'
                                      ? 'motion'
                                      : 'posters',
                            type: want,
                            zipHas: has,
                            zipMetadata: zipMeta, // Store metadata for use in createMediaItem
                        });
                        seen.add(baseName);
                    } catch (e) {
                        logger.debug(
                            `LocalDirectorySource: Failed to inspect ZIP ${zipFull}: ${e?.message}`
                        );
                    }
                }
            }
        }
        if (results.length) {
            logger.debug(
                `LocalDirectorySource: Found ${results.length} ${want} items inside ZIP posterpacks (manual/plex/jellyfin)`
            );
        }
        return results;
    }

    /**
     * Build a cinema-only motion media item from a ZIP posterpack record.
     * @param {{path:string, directory:string, type:string, zipHas?:any, zipMetadata?:any}} file
     */
    createMotionZipPosterpackMediaItem(file) {
        const zipMeta =
            file?.zipMetadata && typeof file.zipMetadata === 'object' ? file.zipMetadata : {};
        const title =
            zipMeta.title || zipMeta.name || zipMeta.originalTitle || path.parse(file.path).name;
        const year = zipMeta.year || zipMeta.releaseYear || zipMeta.releasedYear || null;

        const slugify = s =>
            String(s || '')
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 120);

        // Build relative zip path against first matching root
        let rel = file.path;
        for (const base of this.rootPaths) {
            const candidate = path.relative(base, file.path);
            if (!candidate.startsWith('..')) {
                rel = candidate;
                break;
            }
        }
        const relUrlPath = rel.replace(/\\/g, '/');
        const encodedZip = encodeURIComponent(relUrlPath);

        const posterUrl = `/local-posterpack?zip=${encodedZip}&entry=poster`;
        const motionPosterUrl = `/local-posterpack?zip=${encodedZip}&entry=motion`;
        const backgroundUrl = file.zipHas?.background
            ? `/local-posterpack?zip=${encodedZip}&entry=background`
            : null;
        const thumbnailUrl = file.zipHas?.thumbnail
            ? `/local-posterpack?zip=${encodedZip}&entry=thumbnail`
            : posterUrl;

        return {
            title,
            year,
            poster: thumbnailUrl,
            posterUrl: thumbnailUrl,
            background: backgroundUrl,
            backgroundUrl,
            motionPosterUrl,
            isMotionPoster: true,
            type: 'motion',
            source: 'local',
            sourceId: zipMeta.sourceId || `local-motion-zip-${slugify(title)}-${year || ''}`,
            key: `local-motion-zip-${slugify(title)}-${year || ''}`,
            metadata: {
                ...zipMeta,
                overview: zipMeta.overview || zipMeta.summary || null,
                tagline: zipMeta.tagline || null,
                genre: zipMeta.genres || zipMeta.genre || [],
            },
            usage: {
                cinema: true,
                wallart: false,
                screensaver: false,
            },
            localPath: file.path,
            directory: this.directories.motion,
            extension: 'zip',
        };
    }

    /**
     * Browse directory contents for admin interface
     * @param {string} relativePath - Relative path from root directory
     * @param {string} type - Type filter (all, files, directories)
     * @returns {Promise<Object>} Directory contents with files and directories
     */
    async browseDirectory(relativePath = '', type = 'all') {
        try {
            // Normalize and anchor to configured rootPath
            const base = this.rootPath ? path.resolve(this.rootPath) : path.resolve('/');
            const reqRaw = typeof relativePath === 'string' ? relativePath.trim() : '';

            // Determine target path: interpret incoming path as anchored to base
            // Accept three forms:
            // 1) empty or '/' → base
            // 2) absolute that starts with base → use as-is
            // 3) absolute that doesn't start with base → treat as relative to base (strip leading '/')
            // 4) relative → join with base
            let targetPath;
            if (!reqRaw || reqRaw === '/' || reqRaw === '.') {
                targetPath = base;
            } else if (path.isAbsolute(reqRaw)) {
                const abs = path.resolve(reqRaw);
                if (abs === base || (abs + path.sep).startsWith(base + path.sep)) {
                    targetPath = abs;
                } else {
                    // Treat absolute-from-root UI paths like '/backgrounds' as relative to base
                    targetPath = path.resolve(base, reqRaw.replace(/^\/+/, ''));
                }
            } else {
                targetPath = path.resolve(base, reqRaw);
            }

            // Security: restrict to base (rootPath). Allow base itself.
            const withinBase =
                targetPath === base || (targetPath + path.sep).startsWith(base + path.sep);
            if (!withinBase) {
                throw new Error('Path outside configured root');
            }

            // Check if directory exists, create it if it doesn't (for standard directories)
            if (!(await fs.pathExists(targetPath))) {
                // Only auto-create known media directories
                const knownDirs = [
                    this.directories.posters,
                    this.directories.backgrounds,
                    this.directories.motion,
                    this.directories.complete,
                    path.join(this.directories.complete, 'plex-export'),
                    path.join(this.directories.complete, 'jellyfin-export'),
                    path.join(this.directories.complete, 'manual'),
                ];

                const relPath = path.relative(base, targetPath);
                const isKnownDir = knownDirs.includes(relPath);

                if (isKnownDir) {
                    logger.info(`LocalDirectorySource: Auto-creating directory ${targetPath}`);
                    await fs.ensureDir(targetPath);
                } else {
                    throw Object.assign(new Error('Directory not found'), { code: 'ENOENT' });
                }
            }

            const stat = await fs.stat(targetPath);
            if (!stat.isDirectory()) {
                throw new Error('Path is not a directory');
            }

            // Read directory contents
            const items = await fs.readdir(targetPath, { withFileTypes: true });

            // helper: compute recursive directory size with simple cycle guard
            const dirSize = async dir => {
                let total = 0;
                const stack = [dir];
                const visited = new Set();
                while (stack.length) {
                    const cur = stack.pop();
                    if (visited.has(cur)) continue;
                    visited.add(cur);
                    let entries;
                    try {
                        entries = await fs.readdir(cur, { withFileTypes: true });
                    } catch (_) {
                        continue;
                    }
                    for (const ent of entries) {
                        if (
                            ent.name === this.directories.system ||
                            ent.name.endsWith('.poster.json')
                        )
                            continue;
                        const full = path.join(cur, ent.name);
                        try {
                            const st = await fs.stat(full);
                            if (st.isDirectory()) stack.push(full);
                            else if (st.isFile()) total += st.size;
                        } catch (e) {
                            logger.debug(
                                `LocalDirectorySource: Failed to stat during size calc for ${full}: ${e?.message}`
                            );
                        }
                    }
                }
                return total;
            };

            // helper: recursively count files (not directories) under a folder
            const dirFileCount = async dir => {
                let total = 0;
                const stack = [dir];
                const visited = new Set();
                while (stack.length) {
                    const cur = stack.pop();
                    if (visited.has(cur)) continue;
                    visited.add(cur);
                    let entries;
                    try {
                        entries = await fs.readdir(cur, { withFileTypes: true });
                    } catch (_) {
                        continue;
                    }
                    for (const ent of entries) {
                        if (
                            ent.name === this.directories.system ||
                            ent.name.endsWith('.poster.json')
                        )
                            continue;
                        const full = path.join(cur, ent.name);
                        try {
                            const st = await fs.stat(full);
                            if (st.isDirectory()) {
                                stack.push(full);
                            } else if (st.isFile()) {
                                total += 1;
                            }
                        } catch (e) {
                            logger.debug(
                                `LocalDirectorySource: Failed to stat during count for ${full}: ${e?.message}`
                            );
                        }
                    }
                }
                return total;
            };

            const directories = [];
            const files = [];

            const motionRootAbs = path.join(base, this.directories.motion);
            const isBrowsingMotionRoot = path.resolve(targetPath) === path.resolve(motionRootAbs);

            const summarizeMotionPack = async dirName => {
                const pills = [];
                const packPath = path.join(targetPath, dirName);
                let entries;
                try {
                    entries = await fs.readdir(packPath, { withFileTypes: true });
                } catch (_) {
                    return null;
                }
                const fileNames = entries.filter(e => e.isFile()).map(e => e.name);
                const has = re => fileNames.some(n => re.test(n));
                if (has(/^metadata\.json$/i)) pills.push('metadata');
                if (has(/^(motion|poster)\.(mp4|webm|m4v|mov|mkv|avi)$/i)) pills.push('motion');
                if (
                    has(/^poster\.(jpg|jpeg|png|webp)$/i) ||
                    has(/^(thumb|thumbnail)\.(jpg|jpeg|png|webp)$/i)
                )
                    pills.push('thumbnail');
                if (has(/^(background|backdrop)\.(jpg|jpeg|png|webp)$/i)) pills.push('background');
                return pills.length ? pills : null;
            };

            for (const item of items) {
                try {
                    if (item.isDirectory()) {
                        // Hide internal system directory from listings
                        if (item.name === this.directories.system) {
                            continue;
                        }
                        if (type === 'all' || type === 'directories') {
                            // compute size recursively and count files recursively (folders not counted)
                            let sizeBytes = 0;
                            let itemCount = 0;
                            try {
                                sizeBytes = await dirSize(path.join(targetPath, item.name));
                                itemCount = await dirFileCount(path.join(targetPath, item.name));
                            } catch (e) {
                                logger.debug(
                                    `LocalDirectorySource: Failed to compute dir size for ${path.join(
                                        targetPath,
                                        item.name
                                    )}: ${e?.message}`
                                );
                            }
                            const dirEntry = { name: item.name, sizeBytes, itemCount };
                            if (isBrowsingMotionRoot) {
                                const dirPills = await summarizeMotionPack(item.name);
                                if (dirPills) dirEntry.dirPills = dirPills;
                            }
                            directories.push(dirEntry);
                        }
                    } else if (item.isSymbolicLink()) {
                        // Include symlinked directories
                        const linkPath = path.join(targetPath, item.name);
                        const s = await fs.stat(linkPath).catch(() => null);
                        if (
                            s?.isDirectory() &&
                            item.name !== this.directories.system &&
                            (type === 'all' || type === 'directories')
                        ) {
                            let sizeBytes = 0;
                            let itemCount = 0;
                            try {
                                sizeBytes = await dirSize(linkPath);
                                itemCount = await dirFileCount(linkPath);
                            } catch (e) {
                                logger.debug(
                                    `LocalDirectorySource: Failed to compute symlinked dir size for ${linkPath}: ${e?.message}`
                                );
                            }
                            const dirEntry = { name: item.name, sizeBytes, itemCount };
                            if (isBrowsingMotionRoot) {
                                const dirPills = await summarizeMotionPack(item.name);
                                if (dirPills) dirEntry.dirPills = dirPills;
                            }
                            directories.push(dirEntry);
                        }
                    } else if (item.isFile()) {
                        // Hide generated metadata files from listings
                        if (item.name.endsWith('.poster.json')) {
                            continue;
                        }
                        if (type === 'all' || type === 'files') {
                            let sizeBytes = 0;
                            let zipPills = null;
                            try {
                                const st = await fs.stat(path.join(targetPath, item.name));
                                if (st?.isFile()) sizeBytes = st.size;
                                // If this is a ZIP inside complete/*, summarize its contents
                                if (/\.zip$/i.test(item.name)) {
                                    const fullZip = path.join(targetPath, item.name);
                                    if (
                                        this.isInCompleteExport(fullZip) ||
                                        this.isInMotionDirectory(fullZip)
                                    ) {
                                        try {
                                            const zip = new AdmZip(fullZip);
                                            const entries = zip
                                                .getEntries()
                                                .filter(e => !e.isDirectory);
                                            const has = pattern =>
                                                entries.some(e => pattern.test(e.entryName));
                                            zipPills = [];
                                            if (has(/(^|\/)poster\.(jpg|jpeg|png|webp)$/i))
                                                zipPills.push('poster');
                                            if (
                                                has(
                                                    /(^|\/)(background|backdrop)\.(jpg|jpeg|png|webp)$/i
                                                )
                                            )
                                                zipPills.push('background');
                                            if (has(/(^|\/)thumbnail\.(jpg|jpeg|png|webp)$/i))
                                                zipPills.push('thumbnail');
                                            if (has(/(^|\/)clearlogo\.(png|webp)$/i))
                                                zipPills.push('clearlogo');
                                            if (has(/(^|\/)banner\.(jpg|jpeg|png|webp)$/i))
                                                zipPills.push('banner');
                                            if (has(/(^|\/)fanart-\d+\.(jpg|jpeg|png|webp)$/i))
                                                zipPills.push('fanart');
                                            if (has(/(^|\/)disc\.(png|jpg|jpeg|webp|svg)$/i))
                                                zipPills.push('disc');
                                            if (has(/(^|\/)people\/.*\.(jpg|jpeg|png|webp)$/i))
                                                zipPills.push('cast');
                                            if (has(/(^|\/)metadata\.json$/i))
                                                zipPills.push('metadata');
                                            if (has(/(^|\/)cd\.(jpg|jpeg|png|webp|svg)$/i))
                                                zipPills.push('cd');
                                            if (has(/(^|\/)trailer\.(mp4|mkv|avi|mov|webm|m4v)$/i))
                                                zipPills.push('trailer');
                                            if (has(/(^|\/)motion\.(mp4|mkv|avi|mov|webm|m4v)$/i))
                                                zipPills.push('motion');
                                            if (has(/(^|\/)theme\.(mp3|flac|wav|ogg|m4a|aac)$/i))
                                                zipPills.push('theme');
                                        } catch (e) {
                                            logger.debug(
                                                `LocalDirectorySource: ZIP summary failed for ${fullZip}: ${e?.message}`
                                            );
                                        }
                                    }
                                }
                            } catch (e) {
                                logger.debug(
                                    `LocalDirectorySource: Failed to stat file for size ${path.join(
                                        targetPath,
                                        item.name
                                    )}: ${e?.message}`
                                );
                            }
                            const fileEntry = { name: item.name, sizeBytes };
                            if (zipPills && zipPills.length) fileEntry.zipPills = zipPills;
                            files.push(fileEntry);
                        }
                    }
                } catch (e) {
                    // Skip entries we cannot stat
                    logger.debug(
                        `LocalDirectorySource: Skipped entry ${item.name} during browse due to error: ${e?.message}`
                    );
                }
            }

            return {
                basePath: base,
                currentPath: targetPath,
                directories: directories.sort((a, b) => a.name.localeCompare(b.name)),
                files: files.sort((a, b) => a.name.localeCompare(b.name)),
                totalItems: directories.length + files.length,
            };
        } catch (error) {
            logger.error('LocalDirectorySource: Browse directory error:', error);
            throw error;
        }
    }

    /**
     * Lightweight summary for admin UI.
     * Counts files recursively under the standard top-level folders.
     * Uses a short in-memory cache to avoid repeated heavy IO when the UI polls.
     * @param {{ force?: boolean, ttlMs?: number }} [opts]
     * @returns {Promise<{ totalItems: number, breakdown: { posters: number, backgrounds: number, motion: number, complete: number } }>}
     */
    async getLocalSummary(opts = {}) {
        const force = opts.force === true;
        const ttlMs = Number.isFinite(Number(opts.ttlMs))
            ? Math.max(1000, Number(opts.ttlMs))
            : 15_000;

        try {
            if (!this.__localSummaryCache) this.__localSummaryCache = { expiresAt: 0, value: null };
        } catch (_) {
            // ignore
        }

        try {
            const cached = this.__localSummaryCache;
            if (!force && cached && cached.value && Date.now() < cached.expiresAt) {
                return cached.value;
            }
        } catch (_) {
            // ignore cache read
        }

        const base = this.rootPath ? path.resolve(this.rootPath) : path.resolve('/');

        const countFilesRecursive = async absDir => {
            let total = 0;
            const stack = [absDir];
            const visited = new Set();
            while (stack.length) {
                const cur = stack.pop();
                if (!cur || visited.has(cur)) continue;
                visited.add(cur);
                let entries;
                try {
                    entries = await fs.readdir(cur, { withFileTypes: true });
                } catch (_) {
                    continue;
                }
                for (const ent of entries) {
                    // Hide internal system directory and generated metadata files
                    if (ent.name === this.directories.system || ent.name.endsWith('.poster.json')) {
                        continue;
                    }
                    const full = path.join(cur, ent.name);
                    try {
                        const st = await fs.stat(full);
                        if (st.isDirectory()) stack.push(full);
                        else if (st.isFile()) total += 1;
                    } catch (_) {
                        // ignore
                    }
                }
            }
            return total;
        };

        const posters = await countFilesRecursive(path.join(base, this.directories.posters));
        const backgrounds = await countFilesRecursive(
            path.join(base, this.directories.backgrounds)
        );
        const motion = await countFilesRecursive(path.join(base, this.directories.motion));
        const complete = await countFilesRecursive(path.join(base, this.directories.complete));
        const value = {
            totalItems: posters + backgrounds + motion + complete,
            breakdown: { posters, backgrounds, motion, complete },
        };

        try {
            this.__localSummaryCache = { expiresAt: Date.now() + ttlMs, value };
        } catch (_) {
            // ignore
        }

        return value;
    }

    /**
     * Process files and create media items
     * @param {Array} files - Array of file objects
     * @param {number} limit - Maximum number of items to process
     * @returns {Promise<Array>} Array of media items
     */
    async processFiles(files, limit) {
        const mediaItems = [];
        const filesToProcess = files.slice(0, limit);

        for (const file of filesToProcess) {
            try {
                // Load or create metadata for file
                const metadata = await this.loadOrCreateMetadata(file);

                // Create media item in standard format
                const mediaItem = this.createMediaItem(file, metadata);

                mediaItems.push(mediaItem);
            } catch (error) {
                logger.error(`LocalDirectorySource: Failed to process file ${file.path}:`, error);
                this.metrics.errors++;
            }
        }

        return mediaItems;
    }

    /**
     * Load existing metadata or create new from filename
     * @param {Object} file - File object
     * @returns {Promise<Object>} Metadata object
     */
    async loadOrCreateMetadata(file) {
        const metadataPath = this.getMetadataPath(file.path);

        // Fast-path: return cached metadata if available to avoid duplicate IO/logging
        try {
            if (this.indexCache.has(metadataPath)) {
                return this.indexCache.get(metadataPath);
            }
        } catch (_) {
            // Intentionally ignore cache lookup errors (cache may be in transient state)
        }

        // Try to load existing metadata
        if (await fs.pathExists(metadataPath)) {
            try {
                const metadata = await fs.readJson(metadataPath);
                // Cache for subsequent accesses during this cycle
                try {
                    this.indexCache.set(metadataPath, metadata);
                } catch (_) {
                    // Non-fatal: cache insertion failed, continue without cache
                }
                logger.debug(`LocalDirectorySource: Loaded metadata for ${file.name}`);
                return metadata;
            } catch (error) {
                logger.warn(
                    `LocalDirectorySource: Failed to load metadata for ${file.name}, regenerating`
                );
            }
        }

        // Generate new metadata from filename
        const metadata = this.parseFilename(file.name, file);

        // Save metadata to file. Files in a folder that can only be read are shown just as well.
        await this.saveMetadata(metadataPath, metadata);

        logger.debug(`LocalDirectorySource: Generated metadata for ${file.name}`);
        return metadata;
    }

    /**
     * Parse filename to extract metadata
     * @param {string} filename - Original filename
     * @param {Object} file - File object with stats
     * @returns {Object} Parsed metadata
     */
    parseFilename(filename, file) {
        const nameWithoutExt = path.parse(filename).name;

        // Try to parse "Title (Year)" format
        const yearMatch = nameWithoutExt.match(/\((\d{4})\)/);
        const title = titleFromName(nameWithoutExt);
        const year = yearMatch ? parseInt(yearMatch[1], 10) : null;

        // Generate clean name for internal use
        const cleanTitle = this.generateCleanName(nameWithoutExt);

        return {
            originalTitle: nameWithoutExt,
            originalFilename: filename,
            cleanTitle: cleanTitle,
            title: title,
            year: year,
            genre: [],
            tags: [],
            source: 'local-directory',
            created: new Date().toISOString(),
            lastModified: file.modified.toISOString(),
            fileSize: file.size,
            resolution: null, // Will be detected later if needed
            usage: {
                cinema: true,
                wallart: true,
                screensaver: file.directory === 'backgrounds',
            },
            statistics: {
                views: 0,
                lastUsed: null,
            },
        };
    }

    /**
     * Generate a clean name, which tells the titles apart
     * @param {string} originalName - Original name
     * @returns {string} Clean name
     */
    generateCleanName(originalName) {
        return originalName
            .toLowerCase()
            .normalize('NFC')
            .replace(/[^\p{L}\p{N}\s-]/gu, '') // Remove special chars except spaces and hyphens
            .replace(/\s+/g, '-') // Replace spaces with hyphens
            .replace(/-+/g, '-') // Replace multiple hyphens with single
            .replace(/^-|-$/g, ''); // Remove leading/trailing hyphens
    }

    /**
     * Get metadata file path for a media file
     * @param {string} filePath - Path to media file
     * @returns {string} Path to metadata file
     */
    getMetadataPath(filePath) {
        const dir = path.dirname(filePath);
        const basename = path.parse(filePath).name;
        return path.join(dir, `${basename}.poster.json`);
    }

    /**
     * Save metadata to JSON file
     * @param {string} metadataPath - Path to metadata file
     * @param {Object} metadata - Metadata object
     */
    async saveMetadata(metadataPath, metadata) {
        // Keep metadata in cache for this session to prevent duplicate reload/log lines
        this.indexCache.set(metadataPath, metadata);
        try {
            await fs.outputJson(metadataPath, metadata, { spaces: 2 });
            logger.debug(`LocalDirectorySource: Saved metadata to ${metadataPath}`);
            return true;
        } catch (error) {
            const folder = path.dirname(metadataPath);
            if (!this.readOnlyFolders.has(folder)) {
                this.readOnlyFolders.add(folder);
                logger.warn(`LocalDirectorySource: Cannot save metadata in ${folder}`, {
                    error: error.message,
                });
            }
            return false;
        }
    }

    /**
     * Create standardized media item
     * @param {Object} file - File object
     * @param {Object} metadata - Metadata object
     * @returns {Object} Media item
     */
    createMediaItem(file, metadata) {
        // Generate URL path relative to local directory
        // Build URL relative to the first matching root
        let relativePath = file.path;
        for (const base of this.rootPaths) {
            const rel = path.relative(base, file.path);
            if (!rel.startsWith('..')) {
                relativePath = rel;
                break;
            }
        }
        const relUrlPath = relativePath.replace(/\\/g, '/');
        const isZip = (file.extension || '').toLowerCase() === 'zip';

        // If file has ZIP metadata (from posterpack), use enriched metadata
        const enrichedMeta = isZip && file.zipMetadata ? file.zipMetadata : {};

        // If this media is backed by a ZIP posterpack, stream the inner entry on demand
        // Names may contain characters with a meaning in URLs, such as # ? and %
        let mediaUrl = `/local-media/${relUrlPath.split('/').map(encodeURIComponent).join('/')}`;
        let clearlogoPath = null;
        let backgroundUrl = metadata.backgroundPath || null;
        let thumbnailUrl = metadata.thumbnailPath || null;
        let bannerUrl = null;
        let trailerUrl = null;
        let themeUrl = null;
        if (isZip) {
            const entry = file.type === 'background' ? 'background' : 'poster';
            const encoded = encodeURIComponent(relUrlPath);
            mediaUrl = `/local-posterpack?zip=${encoded}&entry=${entry}`;
            // Provide clearlogo path if available; client normalizer may pick this up
            if (!file.zipHas || file.zipHas.clearlogo)
                clearlogoPath = `/local-posterpack?zip=${encoded}&entry=clearlogo`;
            // If ZIP contains background/thumbnail/banner/trailer/theme, expose streaming URLs
            try {
                if (file.zipHas && file.zipHas.background) {
                    backgroundUrl = `/local-posterpack?zip=${encoded}&entry=background`;
                }
                if (file.zipHas && file.zipHas.thumbnail) {
                    thumbnailUrl = `/local-posterpack?zip=${encoded}&entry=thumbnail`;
                }
                // Check if banner exists in ZIP
                if (enrichedMeta.images && enrichedMeta.images.banner) {
                    bannerUrl = `/local-posterpack?zip=${encoded}&entry=banner`;
                }
                // Check if trailer exists in ZIP
                if (file.zipHas && file.zipHas.trailer) {
                    trailerUrl = `/local-posterpack?zip=${encoded}&entry=trailer`;
                }
                // Check if theme music exists in ZIP
                if (file.zipHas && file.zipHas.theme) {
                    themeUrl = `/local-posterpack?zip=${encoded}&entry=theme`;
                }
            } catch (_) {
                /* ignore */
            }
        }

        return {
            type: enrichedMeta.itemType || null,
            title: enrichedMeta.title || metadata.title,
            year: enrichedMeta.year || metadata.year,
            poster: mediaUrl,
            background: backgroundUrl,
            clearart: metadata.clearartPath || null,
            clearlogoPath: clearlogoPath || metadata.clearlogoPath || null,
            // Compat with UI schema
            backgroundUrl: backgroundUrl,
            clearLogoUrl: clearlogoPath || metadata.clearlogoPath || null,
            thumbnailUrl: thumbnailUrl,
            bannerUrl: bannerUrl,
            trailerUrl: trailerUrl,
            themeUrl: themeUrl || enrichedMeta.themeMusic || enrichedMeta.themeUrl || null,
            metadata: {
                genre: enrichedMeta.genres || metadata.genre || [],
                rating: enrichedMeta.rating || metadata.rating || null,
                overview: enrichedMeta.overview || metadata.overview || null,
                cast: enrichedMeta.cast || metadata.cast || [],
                // Enriched metadata from posterpack
                tagline: enrichedMeta.tagline || null,
                contentRating: enrichedMeta.contentRating || null,
                directors: enrichedMeta.directors || [],
                writers: enrichedMeta.writers || [],
                producers: enrichedMeta.producers || [],
                directorsDetailed: enrichedMeta.directorsDetailed || [],
                writersDetailed: enrichedMeta.writersDetailed || [],
                producersDetailed: enrichedMeta.producersDetailed || [],
                studios: enrichedMeta.studios || [],
                guids: enrichedMeta.guids || [],
                imdbUrl: enrichedMeta.imdbUrl || null,
                rottenTomatoes: enrichedMeta.rottenTomatoes || null,
                releaseDate: enrichedMeta.releaseDate || null,
                runtimeMs: enrichedMeta.runtimeMs || null,
                qualityLabel: enrichedMeta.qualityLabel || null,
                mediaStreams: enrichedMeta.mediaStreams || null,
                // Enriched metadata (phase 1)
                collections: enrichedMeta.collections || null,
                countries: enrichedMeta.countries || null,
                audienceRating: enrichedMeta.audienceRating || null,
                viewCount: enrichedMeta.viewCount || null,
                skipCount: enrichedMeta.skipCount || null,
                lastViewedAt: enrichedMeta.lastViewedAt || null,
                userRating: enrichedMeta.userRating || null,
                originalTitle: enrichedMeta.originalTitle || null,
                titleSort: enrichedMeta.titleSort || null,
                // Enriched metadata (phase 2)
                slug: enrichedMeta.slug || null,
                contentRatingAge: enrichedMeta.contentRatingAge || null,
                addedAt: enrichedMeta.addedAt || null,
                updatedAt: enrichedMeta.updatedAt || null,
                ultraBlurColors: enrichedMeta.ultraBlurColors || null,
                ratingsDetailed: enrichedMeta.ratingsDetailed || null,
                parentalGuidance: enrichedMeta.parentalGuidance || null,
                chapters: enrichedMeta.chapters || null,
                markers: enrichedMeta.markers || null,
                // Enriched metadata (phase 3: Advanced Metadata)
                extras: enrichedMeta.extras || null,
                related: enrichedMeta.related || null,
                lockedFields: enrichedMeta.lockedFields || null,
                // Technical metadata
                audioTracks: enrichedMeta.audioTracks || null,
                subtitles: enrichedMeta.subtitles || null,
                videoStreams: enrichedMeta.videoStreams || null,
                hasHDR: enrichedMeta.hasHDR || null,
                hasDolbyVision: enrichedMeta.hasDolbyVision || null,
                is3D: enrichedMeta.is3D || null,
                containerFormat: enrichedMeta.containerFormat || null,
                totalFileSize: enrichedMeta.totalFileSize || null,
                totalBitrate: enrichedMeta.totalBitrate || null,
                optimizedForStreaming: enrichedMeta.optimizedForStreaming || null,
                // File & location info
                filePaths: enrichedMeta.filePaths || null,
                fileDetails: enrichedMeta.fileDetails || null,
            },
            // Add extras and related at top level for posterpack generation
            extras: enrichedMeta.extras || null,
            related: enrichedMeta.related || null,
            source: 'local',
            sourceId: enrichedMeta.sourceId || metadata.cleanTitle,
            originalFilename: metadata.originalFilename,
            fileSize: metadata.fileSize,
            lastModified: metadata.lastModified,
            usage: metadata.usage,
            statistics: metadata.statistics,
            // Additional local directory specific fields
            localPath: file.path,
            directory: file.directory,
            extension: file.extension,
        };
    }

    /**
     * Create directory structure
     */
    async createDirectoryStructure() {
        if (!this.rootPath) {
            throw new Error('Root path not configured');
        }

        try {
            // Create main directories
            const dirsToCreate = [
                this.directories.posters,
                this.directories.backgrounds,
                this.directories.motion,
                path.join(this.directories.complete, 'plex-export'),
                path.join(this.directories.complete, 'jellyfin-emby-export'),
                path.join(this.directories.complete, 'romm-export'),
                path.join(this.directories.complete, 'manual'),
                this.directories.system,
                path.join(this.directories.system, 'logs'),
            ];

            for (const base of this.rootPaths) {
                try {
                    for (const dir of dirsToCreate) {
                        const fullPath = path.join(base, dir);
                        await fs.ensureDir(fullPath);
                        logger.debug(`LocalDirectorySource: Created directory ${fullPath}`);
                    }
                    const systemConfigPath = path.join(
                        base,
                        this.directories.system,
                        'config.json'
                    );
                    if (!(await fs.pathExists(systemConfigPath))) {
                        const systemConfig = {
                            version: '1.0.0',
                            created: new Date().toISOString(),
                            directories: this.directories,
                        };
                        await fs.writeJson(systemConfigPath, systemConfig, { spaces: 2 });
                    }
                } catch (error) {
                    // Such as a folder on a NAS that can only be read, or that is away. The other
                    // folders do not depend on it.
                    if (base === this.rootPaths[0]) throw error;
                    logger.warn(`LocalDirectorySource: Cannot write in ${base}`, {
                        error: error.message,
                    });
                }
            }

            // Migration: move complete/jellyfin-export contents -> complete/jellyfin-emby-export
            // Works even if the new folder already exists.
            for (const base of this.rootPaths) {
                const legacyDir = path.join(base, this.directories.complete, 'jellyfin-export');
                const newDir = path.join(base, this.directories.complete, 'jellyfin-emby-export');
                try {
                    const legacyExists = await fs.pathExists(legacyDir);
                    if (!legacyExists) continue;

                    await fs.ensureDir(newDir);

                    let moved = 0;
                    let skipped = 0;
                    let entries = [];
                    try {
                        entries = await fs.readdir(legacyDir, { withFileTypes: true });
                    } catch (e) {
                        logger.warn(
                            `LocalDirectorySource: Failed to read legacy jellyfin-export folder: ${e?.message}`
                        );
                        continue;
                    }

                    for (const ent of entries) {
                        if (!ent || !ent.name) continue;
                        const src = path.join(legacyDir, ent.name);
                        const dst = path.join(newDir, ent.name);
                        try {
                            const existsDst = await fs.pathExists(dst);
                            if (existsDst) {
                                skipped++;
                                continue;
                            }
                            await fs.move(src, dst, { overwrite: false });
                            moved++;
                        } catch (e) {
                            skipped++;
                            logger.warn(
                                `LocalDirectorySource: Failed to migrate ${src} -> ${dst}: ${e?.message}`
                            );
                        }
                    }

                    // If legacy folder is now empty, remove it so installs see the rename.
                    try {
                        const remaining = await fs.readdir(legacyDir);
                        if (!remaining.length) {
                            await fs.remove(legacyDir);
                        }
                    } catch (_) {
                        // ignore
                    }

                    if (moved || skipped) {
                        logger.info(
                            'LocalDirectorySource: Migrated jellyfin-export folder contents',
                            {
                                legacyDir,
                                newDir,
                                moved,
                                skipped,
                            }
                        );
                    }
                } catch (e) {
                    logger.warn(
                        `LocalDirectorySource: Failed to migrate jellyfin-export folder: ${e?.message}`
                    );
                }
            }

            logger.info('LocalDirectorySource: Directory structure created successfully');
        } catch (error) {
            logger.error('LocalDirectorySource: Failed to create directory structure:', error);
            throw error;
        }
    }

    /**
     * Start file system watcher
     */
    async startFileWatcher() {
        if (!this.enabled || !this.rootPath || this.watcher) {
            return;
        }

        try {
            const watchRoots = this.rootPaths.map(p => path.resolve(p));
            // @ts-ignore - chokidar.watch() accepts string[] | string as first argument
            this.watcher = chokidar.watch(watchRoots, {
                // @ts-ignore - ignored array accepts mixed string[] and RegExp
                // Metadata files and everything that is hidden, such as our own .posterrama folder
                ignored: file =>
                    file.endsWith('.poster.json') ||
                    watchRoots.some(
                        root =>
                            file.startsWith(root + path.sep) &&
                            /(^|[\\/])\./.test(file.slice(root.length + 1))
                    ),
                // A large file that is still being copied counts once it is complete
                awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 250 },
                persistent: true,
                ignoreInitial: true,
                ignorePermissionErrors: true,
                depth: 2, // Limit depth to prevent excessive watching
            });

            this.watcher.on('add', filePath => {
                logger.debug(`LocalDirectorySource: File added: ${filePath}`);
                this.onFileAdded(filePath);
            });

            this.watcher.on('unlink', filePath => {
                logger.debug(`LocalDirectorySource: File removed: ${filePath}`);
                this.onFileRemoved(filePath);
            });

            this.watcher.on('change', filePath => {
                logger.debug(`LocalDirectorySource: File changed: ${filePath}`);
                this.onFileChanged(filePath);
            });

            // Watching is an extra: the files themselves can still be read, so this does not count as
            // an error of the source. Some systems allow only so many watched folders.
            this.watcher.on('error', async error => {
                if (!this.watcher) return;
                logger.warn(
                    'LocalDirectorySource: Cannot watch the folder; new files show up after reading it again',
                    { error: /** @type {Error} */ (error)?.message }
                );
                await this.stopFileWatcher();
            });

            logger.info('LocalDirectorySource: File watcher started');
        } catch (error) {
            logger.error('LocalDirectorySource: Failed to start file watcher:', error);
            await this.handleError('startFileWatcher', /** @type {Error} */ (error));
        }
    }

    /**
     * Stop file system watcher
     */
    async stopFileWatcher() {
        if (this.watcher) {
            const watcher = this.watcher;
            this.watcher = null;
            await watcher.close();
            logger.info('LocalDirectorySource: File watcher stopped');
        }
    }

    /**
     * Handle file added event
     * @param {string} filePath - Path of added file
     */
    async onFileAdded(filePath) {
        try {
            // Validate file type and size
            if (await this.validateFile(filePath)) {
                // Clear cache for this file
                this.indexCache.delete(filePath);
                logger.info(`LocalDirectorySource: New file detected: ${filePath}`);
                // Notify listeners so the server can refresh playlist/UI promptly
                try {
                    this.events.emit('file-added', { path: filePath });
                    this.events.emit('media-changed', { path: filePath, kind: 'add' });
                    // Special signal when a ZIP appears under complete/* (manual or exports)
                    const isZip = /\.zip$/i.test(filePath);
                    if (
                        isZip &&
                        (this.isInCompleteExport(filePath) || this.isInManualPosterpack(filePath))
                    ) {
                        this.events.emit('posterpacks-changed', { path: filePath, kind: 'add' });
                    }
                } catch (e) {
                    // Emitting events should never crash the watcher; ignore but log for diagnostics
                    logger.debug(
                        'LocalDirectorySource: emit on file-added failed (ignored):',
                        e?.message || e
                    );
                }

                // ZIP posterpacks under complete/* are never extracted automatically; they are streamed on demand.
            }
        } catch (error) {
            logger.error(`LocalDirectorySource: Error handling added file ${filePath}:`, error);
        }
    }

    /**
     * Handle file removed event
     * @param {string} filePath - Path of removed file
     */
    async onFileRemoved(filePath) {
        try {
            // Remove from cache
            this.indexCache.delete(filePath);

            // The details beside it stay: the file may only be away for a moment, and come back
            this.indexCache.delete(this.getMetadataPath(filePath));
            logger.info(`LocalDirectorySource: File removed: ${filePath}`);
            // Notify listeners so the server can refresh playlist/UI promptly
            try {
                this.events.emit('file-removed', { path: filePath });
                this.events.emit('media-changed', { path: filePath, kind: 'remove' });
                const wasZip = /\.zip$/i.test(filePath);
                if (
                    wasZip &&
                    (this.isInCompleteExport(filePath) || this.isInManualPosterpack(filePath))
                ) {
                    this.events.emit('posterpacks-changed', { path: filePath, kind: 'remove' });
                }
            } catch (e) {
                // Emitting events should never crash the watcher; ignore but log for diagnostics
                logger.debug(
                    'LocalDirectorySource: emit on file-removed failed (ignored):',
                    e?.message || e
                );
            }
        } catch (error) {
            logger.error(`LocalDirectorySource: Error handling removed file ${filePath}:`, error);
        }
    }

    /**
     * Handle file changed event
     * @param {string} filePath - Path of changed file
     */
    async onFileChanged(filePath) {
        try {
            // Clear cache for this file to force reload
            this.indexCache.delete(filePath);
            logger.debug(`LocalDirectorySource: File changed, cache cleared: ${filePath}`);
            // Notify listeners so the server can refresh playlist/UI promptly
            try {
                this.events.emit('file-changed', { path: filePath });
                this.events.emit('media-changed', { path: filePath, kind: 'change' });
                const isZip = /\.zip$/i.test(filePath);
                if (
                    isZip &&
                    (this.isInCompleteExport(filePath) || this.isInManualPosterpack(filePath))
                ) {
                    this.events.emit('posterpacks-changed', { path: filePath, kind: 'change' });
                }
            } catch (e) {
                // Emitting events should never crash the watcher; ignore but log for diagnostics
                logger.debug(
                    'LocalDirectorySource: emit on file-changed failed (ignored):',
                    e?.message || e
                );
            }
        } catch (error) {
            logger.error(`LocalDirectorySource: Error handling changed file ${filePath}:`, error);
        }
    }

    /**
     * Validate file type and size
     * @param {string} filePath - Path to file
     * @returns {Promise<boolean>} True if valid
     */
    async validateFile(filePath) {
        try {
            // Check if file exists
            if (!(await fs.pathExists(filePath))) {
                return false;
            }

            // Check file extension
            const ext = path.extname(filePath).toLowerCase().slice(1);
            if (!this.supportedFormats.includes(ext)) {
                return false;
            }

            // Check file size
            const stats = await fs.stat(filePath);
            if (stats.size > this.maxFileSize) {
                logger.warn(
                    `LocalDirectorySource: File too large: ${filePath} (${stats.size} bytes)`
                );
                return false;
            }

            // Additional file type validation if enabled
            if (this.config.localDirectory?.security?.fileTypeValidation) {
                return await this.validateFileType(filePath);
            }

            return true;
        } catch (error) {
            logger.error(`LocalDirectorySource: Error validating file ${filePath}:`, error);
            return false;
        }
    }

    /**
     * Validate file type by reading file header
     * @param {string} filePath - Path to file
     * @returns {Promise<boolean>} True if valid
     */
    async validateFileType(filePath) {
        try {
            // Read first 4KB of file to detect type
            const buffer = Buffer.alloc(4096);
            const fd = await fs.open(filePath, 'r');
            const { bytesRead } = await fs.read(fd, buffer, 0, 4096, 0);
            await fs.close(fd);

            if (bytesRead === 0) {
                return false;
            }

            // Detect file type from buffer
            const extension = detectExtension(buffer.subarray(0, bytesRead));

            if (!extension) {
                // Fallback to MIME type detection
                const mimeType = mimeTypes.lookup(filePath);
                return mimeType && (mimeType.startsWith('image/') || mimeType.startsWith('video/'));
            }

            // Check if detected type matches expected types
            const validTypes = [
                'jpg',
                'png',
                'gif',
                'webp',
                'bmp',
                'mp4',
                'mov',
                'mkv',
                'webm',
                'avi',
            ];
            return validTypes.includes(extension);
        } catch (error) {
            logger.error(
                `LocalDirectorySource: File type validation failed for ${filePath}:`,
                error
            );
            return false;
        }
    }

    /**
     * Update metrics
     */
    updateMetrics() {
        this.metrics.lastScan = new Date().toISOString();
        this.lastScanTime = Date.now();
    }

    /**
     * Handle errors with graceful degradation
     * @param {string} operation - Operation that failed
     * @param {Error} error - Error object
     */
    async handleError(operation, error) {
        this.errorHandler.count++;
        this.errorHandler.lastError = {
            operation,
            error: error.message,
            timestamp: new Date().toISOString(),
        };

        // Comprehensive error logging
        logger.error(`LocalDirectorySource - ${operation} failed:`, {
            error: error.message,
            stack: error.stack,
            errorCount: this.errorHandler.count,
            rootPath: this.rootPath,
            enabled: this.enabled,
        });

        // Auto-disable if too many errors
        if (this.errorHandler.count >= this.errorHandler.maxErrors) {
            await this.autoDisable();
        }

        this.metrics.errors++;
    }

    /**
     * Auto-disable local directory due to errors
     */
    async autoDisable() {
        logger.warn('LocalDirectorySource: Auto-disabled due to excessive errors');

        this.enabled = false;

        // Stop file watcher
        await this.stopFileWatcher();

        // Clear cache
        this.indexCache.clear();
    }

    /**
     * Get source metrics
     * @returns {Object} Metrics object
     */
    getMetrics() {
        return {
            ...this.metrics,
            enabled: this.enabled,
            rootPath: this.rootPath,
            errorCount: this.errorHandler.count,
            lastError: this.errorHandler.lastError,
            cacheSize: this.indexCache.size,
            watcherActive: !!this.watcher,
        };
    }

    /**
     * Reset metrics
     */
    resetMetrics() {
        this.metrics = {
            totalFiles: 0,
            totalSize: 0,
            lastScan: null,
            errors: 0,
            posterpacks: 0,
        };

        this.errorHandler.count = 0;
        this.errorHandler.lastError = null;

        logger.info('LocalDirectorySource: Metrics reset');
    }

    /**
     * Initialize local directory source
     */
    async initialize() {
        if (!this.enabled) {
            logger.info('LocalDirectorySource: Disabled, skipping initialization');
            return;
        }

        // rootPath is always set (defaults to <cwd>/media)

        try {
            // Ensure directory structure exists and start watcher
            await this.createDirectoryStructure();
            await this.startFileWatcher();

            // Import any existing posterpacks (manual only by default) so the screensaver can use them automatically
            if (this.autoImportPosterpacks === true) {
                try {
                    // By default, only import from complete/manual to avoid mass-importing generated exports
                    await this.importPosterpacks({ includeGenerated: false });
                } catch (e) {
                    logger.warn(
                        `LocalDirectorySource: Initial posterpack import encountered issues: ${e?.message}`
                    );
                }
            } else {
                logger.info(
                    'LocalDirectorySource: Auto-import of posterpacks is disabled (ZIPs will remain only under complete/*).'
                );
            }

            logger.info('LocalDirectorySource: Initialization completed');
        } catch (error) {
            await this.handleError('initialization', error);
        }
    }

    /**
     * Resolve a requested path and guarantee that it stays inside a configured media root.
     * Accepts absolute paths inside a root as well as UI paths relative to the primary root
     * (with or without a leading slash). Symlinks that lead outside the roots are rejected.
     * @param {string} requestedPath - Path supplied by the caller
     * @param {Object} [options]
     * @param {boolean} [options.followTarget=true] - Check where the target itself points to. Use
     *   false when only the directory entry is touched (removing a symlink leaves its target alone).
     * @returns {Promise<string>} Absolute path inside one of the roots
     * @throws {Error} When the path is invalid or outside the media roots
     */
    async resolveContainedPath(requestedPath, { followTarget = true } = {}) {
        const raw = typeof requestedPath === 'string' ? requestedPath.trim() : '';
        if (!raw || raw.includes('\0')) {
            throw new Error('Invalid path');
        }

        const roots = this.rootPaths.map(root => path.resolve(root));
        const isWithin = (base, candidate) => {
            const rel = path.relative(base, candidate);
            return (
                rel === '' ||
                (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
            );
        };

        const absolute = path.isAbsolute(raw) ? path.resolve(raw) : null;
        const resolved =
            absolute && roots.some(root => isWithin(root, absolute))
                ? absolute
                : path.resolve(roots[0], raw.replace(/^[/\\]+/, ''));
        if (!roots.some(root => isWithin(root, resolved))) {
            throw new Error('Path outside configured root');
        }

        // Resolve symlinks of the deepest existing part, so missing files are checked as well
        const realPathOf = async target => {
            const missing = [];
            let current = target;
            for (;;) {
                try {
                    return path.join(await fs.realpath(current), ...missing);
                } catch (error) {
                    const parent = path.dirname(current);
                    if (error.code !== 'ENOENT' || parent === current) throw error;
                    missing.unshift(path.basename(current));
                    current = parent;
                }
            }
        };

        const isRoot = roots.includes(resolved);
        const real =
            followTarget || isRoot
                ? await realPathOf(resolved)
                : path.join(await realPathOf(path.dirname(resolved)), path.basename(resolved));
        const realRoots = await Promise.all(roots.map(realPathOf));
        if (!realRoots.some(root => isWithin(root, real))) {
            throw new Error('Path outside configured root');
        }

        return resolved;
    }

    /**
     * Clean up files and directories
     * @param {Array} operations - Array of cleanup operations
     * @param {boolean} dryRun - Whether to perform a dry run
     * @returns {Promise<Object>} Cleanup results
     */
    async cleanupDirectory(operations = [], dryRun = true) {
        const results = {
            success: true,
            operations: [],
            errors: [],
        };

        try {
            for (const operation of operations) {
                const { type, path: targetPath } = operation;

                if ((type === 'delete-contents' || type === 'delete') && targetPath) {
                    try {
                        // Security check: never touch anything outside the configured media roots
                        const resolvedPath = await this.resolveContainedPath(targetPath, {
                            followTarget: type === 'delete-contents',
                        });
                        if (
                            type === 'delete' &&
                            this.rootPaths.some(root => path.resolve(root) === resolvedPath)
                        ) {
                            throw new Error('Refusing to delete the media root directory');
                        }

                        if (type === 'delete-contents') {
                            // Only delete the contents within the target directory, not the directory itself
                            const stat = await fs.stat(resolvedPath).catch(() => null);
                            if (!stat || !stat.isDirectory()) {
                                throw new Error('Target is not a directory');
                            }
                            let deletedCount = 0;
                            if (!dryRun) {
                                const entries = await fs.readdir(resolvedPath, {
                                    withFileTypes: true,
                                });
                                for (const entry of entries) {
                                    const childPath = path.join(resolvedPath, entry.name);
                                    await fs.remove(childPath);
                                    deletedCount++;
                                }
                            } else {
                                // Dry run: count entries without deleting
                                const entries = await fs.readdir(resolvedPath);
                                deletedCount = entries.length;
                            }
                            results.operations.push({
                                type: 'delete-contents',
                                path: targetPath,
                                deletedCount,
                                status: dryRun ? 'would_delete_contents' : 'contents_deleted',
                            });
                        } else {
                            // Full delete of file or directory
                            if (!dryRun) {
                                const stat = await fs.stat(resolvedPath).catch(() => null);
                                await fs.remove(resolvedPath);
                                // The details stored next to a media file go with it
                                if (stat?.isFile()) {
                                    await fs.remove(this.getMetadataPath(resolvedPath));
                                }
                            }
                            results.operations.push({
                                type: 'delete',
                                path: targetPath,
                                status: dryRun ? 'would_delete' : 'deleted',
                            });
                        }

                        // The app needs its own folders: put them back when one was deleted or cleared
                        const own = this.rootPaths.some(base =>
                            Object.values(this.directories).some(
                                name => path.resolve(base, name) === resolvedPath
                            )
                        );
                        if (!dryRun && own) await this.createDirectoryStructure();
                    } catch (error) {
                        results.errors.push({
                            path: targetPath,
                            error: error.message,
                        });
                    }
                }
            }

            if (results.errors.length > 0) {
                results.success = false;
            }
        } catch (error) {
            logger.error('LocalDirectorySource: Cleanup error:', error);
            results.success = false;
            results.errors.push({ error: error.message });
        }

        return results;
    }

    /**
     * Get file metadata
     * @param {string} filePath - Path to file
     * @param {boolean} _refresh - Whether to refresh cached metadata
     * @returns {Promise<Object>} File metadata
     */
    async getFileMetadata(filePath, _refresh = false) {
        try {
            // Security check: only report on files inside the configured media roots
            const resolvedPath = await this.resolveContainedPath(filePath);

            if (!(await fs.pathExists(resolvedPath))) {
                throw new Error('File not found');
            }

            const stats = await fs.stat(resolvedPath);
            const fileName = path.basename(resolvedPath);
            const ext = path.extname(fileName).toLowerCase().substr(1);

            return {
                path: resolvedPath,
                name: fileName,
                size: stats.size,
                modified: stats.mtime,
                created: stats.birthtime,
                extension: ext,
                isDirectory: stats.isDirectory(),
                isFile: stats.isFile(),
            };
        } catch (error) {
            logger.error('LocalDirectorySource: Get file metadata error:', error);
            throw error;
        }
    }

    /**
     * Get directory statistics
     * @returns {Promise<Object>} Directory statistics
     */
    async getDirectoryStats() {
        try {
            const stats = {
                totalDirectories: 0,
                totalFiles: 0,
                totalSize: 0,
                supportedFiles: 0,
                lastScan: this.lastScanTime,
            };

            // Get stats for each configured directory across all roots
            for (const base of this.rootPaths) {
                for (const dirName of Object.values(this.directories)) {
                    const dirPath = path.join(base, dirName);
                    if (await fs.pathExists(dirPath)) {
                        const dirStats = await this.getDirectoryStatsRecursive(dirPath);
                        stats.totalDirectories += dirStats.directories;
                        stats.totalFiles += dirStats.files;
                        stats.totalSize += dirStats.size;
                        stats.supportedFiles += dirStats.supportedFiles;
                    }
                }
            }

            return stats;
        } catch (error) {
            logger.error('LocalDirectorySource: Get directory stats error:', error);
            throw error;
        }
    }

    /**
     * Get directory statistics recursively
     * @param {string} dirPath - Directory path
     * @returns {Promise<Object>} Directory statistics
     */
    async getDirectoryStatsRecursive(dirPath) {
        const stats = {
            directories: 0,
            files: 0,
            size: 0,
            supportedFiles: 0,
        };

        try {
            const items = await fs.readdir(dirPath, { withFileTypes: true });

            for (const item of items) {
                const itemPath = path.join(dirPath, item.name);

                if (item.isDirectory()) {
                    stats.directories++;
                    const subStats = await this.getDirectoryStatsRecursive(itemPath);
                    stats.directories += subStats.directories;
                    stats.files += subStats.files;
                    stats.size += subStats.size;
                    stats.supportedFiles += subStats.supportedFiles;
                } else if (item.isFile()) {
                    stats.files++;
                    const fileStat = await fs.stat(itemPath);
                    stats.size += fileStat.size;

                    const ext = path.extname(item.name).toLowerCase().substr(1);
                    if (this.supportedFormats.includes(ext)) {
                        stats.supportedFiles++;
                    }
                }
            }
        } catch (error) {
            logger.warn(`Error reading directory ${dirPath}:`, error.message);
        }

        return stats;
    }

    /**
     * Cleanup resources
     */
    async cleanup() {
        await this.stopFileWatcher();
        this.indexCache.clear();
        logger.info('LocalDirectorySource: Cleanup completed');
    }

    /**
     * Rescan local media directories and optionally generate missing metadata
     * @param {Object} options
     * @param {boolean} [options.createMetadata=true] - Whether to create missing *.poster.json files
     * @returns {Promise<Object>} Summary of the rescan
     */
    async rescan(options = {}) {
        const { createMetadata = true } = options;

        const summary = {
            success: true,
            totalFilesScanned: 0,
            metadataCreated: 0,
            errors: [],
        };

        try {
            // Ensure directory structure exists before scanning
            await this.createDirectoryStructure();

            const targetDirs = [
                this.directories.posters,
                this.directories.backgrounds,
                this.directories.motion,
            ];

            for (const dirName of targetDirs) {
                try {
                    const files = await this.scanDirectory(dirName);
                    for (const f of files) {
                        summary.totalFilesScanned++;
                        if (!createMetadata) continue;
                        try {
                            const mdPath = this.getMetadataPath(f.path);
                            const exists = await fs.pathExists(mdPath);
                            if (!exists) {
                                const meta = this.parseFilename(f.name, f);
                                if (await this.saveMetadata(mdPath, meta))
                                    summary.metadataCreated++;
                            }
                        } catch (err) {
                            summary.errors.push({ file: f.path, error: err.message });
                        }
                    }
                } catch (e) {
                    summary.errors.push({ directory: dirName, error: e.message });
                }
            }

            this.updateMetrics();
            if (summary.errors.length > 0) summary.success = false;
            return summary;
        } catch (error) {
            await this.handleError('rescan', error);
            return {
                success: false,
                totalFilesScanned: 0,
                metadataCreated: 0,
                errors: [{ error: error.message }],
            };
        }
    }
}

module.exports = LocalDirectorySource;
