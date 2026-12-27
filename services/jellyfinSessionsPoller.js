/**
 * Jellyfin Sessions Polling Service
 * Polls Jellyfin /Sessions endpoint and caches results
 */

const logger = require('../utils/logger');
const { qualityFromSize } = require('../utils/video-quality');
const EventEmitter = require('events');

const MAX_BACKOFF_MS = 5 * 60 * 1000;

class JellyfinSessionsPoller extends EventEmitter {
    constructor({ getJellyfinClient, config, pollInterval = 10000 }) {
        super();
        this.getJellyfinClient = getJellyfinClient;
        this.config = config;
        this.pollInterval = pollInterval;
        this.isRunning = false;
        this.pollTimer = null;
        this.lastSessions = [];
        this.lastUpdate = null;
        this.errorCount = 0;
        this.maxErrors = 5;
    }

    /**
     * Start polling Jellyfin sessions
     */
    start() {
        if (this.isRunning) {
            logger.debug('Jellyfin sessions poller already running');
            return;
        }

        logger.info('🎬 Starting Jellyfin sessions poller', {
            interval: `${this.pollInterval}ms`,
        });

        this.isRunning = true;
        this.errorCount = 0;

        // Initial poll
        this.poll();
    }

    /**
     * Stop polling
     */
    stop() {
        if (!this.isRunning) return;

        logger.info('Stopping Jellyfin sessions poller');
        this.isRunning = false;

        if (this.pollTimer) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
    }

    /**
     * Restart polling
     */
    restart() {
        logger.info('Restarting Jellyfin sessions poller');
        this.errorCount = 0;
        if (!this.isRunning) {
            this.start();
        }
    }

    /**
     * Poll Jellyfin for active sessions
     */
    async poll() {
        if (!this.isRunning) return;

        try {
            // Find enabled Jellyfin server
            const jellyfinServer = (this.config.mediaServers || []).find(
                s => s.enabled && s.type === 'jellyfin'
            );

            if (!jellyfinServer) {
                // No Jellyfin server configured, stop polling
                logger.debug('No Jellyfin server configured, skipping sessions poll');
                this.clearSessions();
                this.scheduleNextPoll();
                return;
            }

            // Get Jellyfin client
            const jellyfin = await this.getJellyfinClient(jellyfinServer);

            // Fetch sessions - Jellyfin uses /Sessions endpoint
            const response = await jellyfin.http.get('/Sessions');
            const sessions = response?.data || [];

            // Filter to only sessions with NowPlayingItem (currently playing)
            const activeSessions = sessions.filter(session => session.NowPlayingItem);

            // Process sessions into a format similar to Plex for consistency
            const processedSessions = activeSessions.map(session =>
                this.processSession(session, jellyfinServer)
            );

            // Check for changes
            const hasChanges = this.detectChanges(processedSessions);

            this.lastSessions = processedSessions;
            this.lastUpdate = Date.now();
            if (this.errorCount >= this.maxErrors) {
                logger.info('Jellyfin sessions poller: server is reachable again');
            }
            this.errorCount = 0;

            if (hasChanges) {
                this.emit('sessions', processedSessions);
            }

            logger.debug('Jellyfin sessions polled', {
                count: processedSessions.length,
                hasChanges,
            });
        } catch (error) {
            this.errorCount++;
            if (this.errorCount <= this.maxErrors) {
                logger.warn('Failed to poll Jellyfin sessions', {
                    error: error.message,
                    errorCount: this.errorCount,
                });
            }

            if (this.errorCount === this.maxErrors) {
                logger.error('Jellyfin sessions poller: server unreachable, slowing down', {
                    nextAttempt: `${this.getNextDelay()}ms`,
                });
                this.clearSessions();
            }
        }

        this.scheduleNextPoll();
    }

    /**
     * Process a Jellyfin session into our standardized format
     */
    processSession(session, serverConfig) {
        const item = session.NowPlayingItem;
        const playState = session.PlayState || {};

        const itemId = item.Id;

        // Jellyfin uses different image endpoints. A track shows the cover of its album.
        const isTrack = item.Type === 'Audio';
        const thumbId =
            isTrack && item.AlbumId && item.AlbumPrimaryImageTag ? item.AlbumId : itemId;
        const thumb = thumbId ? `/Items/${thumbId}/Images/Primary` : null;
        // Episodes rarely have a backdrop of their own; the series does
        const artId =
            !item.BackdropImageTags?.length && item.ParentBackdropItemId
                ? item.ParentBackdropItemId
                : itemId;
        const art = artId ? `/Items/${artId}/Images/Backdrop` : null;

        // Calculate viewOffset in milliseconds (Jellyfin uses ticks, 10000 ticks = 1ms)
        const positionTicks = playState.PositionTicks || 0;
        const viewOffset = Math.floor(positionTicks / 10000);

        // Duration in milliseconds
        const durationTicks = item.RunTimeTicks || 0;
        const duration = Math.floor(durationTicks / 10000);

        return {
            // Session identifiers
            sessionKey: session.Id,
            ratingKey: item.Id,
            key: `/Items/${item.Id}`,

            // Media info
            type: this.mapMediaType(item.Type),
            title: item.Name || 'Unknown',
            year: item.ProductionYear,
            thumb,
            art,

            // Show and season, or artist and album, like Plex does
            grandparentTitle: item.SeriesName || item.AlbumArtist || item.Artists?.[0] || null,
            grandparentThumb: item.SeriesId ? `/Items/${item.SeriesId}/Images/Primary` : null,
            parentTitle: item.SeasonName || (isTrack ? item.Album : null) || null,
            parentIndex: item.ParentIndexNumber, // Season number
            index: item.IndexNumber, // Episode number

            summary: item.Overview || null,
            tagline: item.Taglines?.[0] || null,
            genres: item.Genres || [],
            directors: (item.People || []).filter(p => p.Type === 'Director').map(p => p.Name),
            studio: item.Studios?.[0]?.Name || null,
            contentRating: item.OfficialRating || null,
            rating: item.CommunityRating || null,
            originallyAvailableAt: item.PremiereDate ? item.PremiereDate.slice(0, 10) : null,
            addedAt: item.DateCreated
                ? Math.floor(new Date(item.DateCreated).getTime() / 1000)
                : null,
            ...this.getTechnicalSpecs(item),

            // Progress info
            viewOffset,
            duration,

            // State - map Jellyfin state to Plex-like format
            state: playState.IsPaused ? 'paused' : 'playing',

            // User info
            username: session.UserName,
            User: {
                id: session.UserId,
                title: session.UserName,
                thumb: session.UserId ? `/Users/${session.UserId}/Images/Primary` : null,
            },

            // Player info
            Player: {
                state: playState.IsPaused ? 'paused' : 'playing',
                device: session.DeviceName || session.Client,
                platform: session.Client,
                product: session.Client,
                title: session.DeviceName || session.Client,
            },

            // Keep original Jellyfin fields for compatibility
            PlayState: playState,
            IsPaused: playState.IsPaused || false,

            // Source identifier
            _source: 'jellyfin',
            _serverName: serverConfig.name || 'Jellyfin',
            serverName: serverConfig.name || 'Jellyfin',
        };
    }

    /**
     * Picture and sound of the playing item, in the format of the Plex poller
     */
    getTechnicalSpecs(item) {
        const streams = Array.isArray(item.MediaStreams) ? item.MediaStreams : [];
        const video = streams.find(s => s.Type === 'Video');
        const audio =
            streams.find(s => s.Type === 'Audio' && s.IsDefault) ||
            streams.find(s => s.Type === 'Audio');
        const codec = audio?.Codec ? audio.Codec.toUpperCase() : null;
        const codecNames = {
            EAC3: 'Dolby Digital+',
            AC3: 'Dolby Digital',
            TRUEHD: 'Dolby TrueHD',
        };
        const channels = audio?.Channels;
        const range = `${video?.VideoRange || ''} ${video?.VideoRangeType || ''}`;

        return {
            resolution: video ? qualityFromSize(video.Width, video.Height) : null,
            width: video?.Width || null,
            videoCodec: video?.Codec || null,
            audioCodec: codecNames[codec] || codec,
            audioChannels: !channels
                ? null
                : channels >= 8
                  ? '7.1'
                  : channels >= 6
                    ? '5.1'
                    : `${channels}.0`,
            aspectRatio: video?.AspectRatio || null,
            hasHDR: /HDR|HLG|DOVI/i.test(range),
            hasDolbyVision: /DOVI/i.test(range),
        };
    }

    /**
     * Map Jellyfin media type to Plex-like type
     */
    mapMediaType(jellyfinType) {
        const typeMap = {
            Movie: 'movie',
            Episode: 'episode',
            Series: 'show',
            Audio: 'track',
            MusicVideo: 'clip',
            Video: 'movie',
        };
        return typeMap[jellyfinType] || 'movie';
    }

    /**
     * Detect if sessions have changed
     */
    detectChanges(newSessions) {
        if (newSessions.length !== this.lastSessions.length) return true;

        for (let i = 0; i < newSessions.length; i++) {
            const newSession = newSessions[i];
            const oldSession = this.lastSessions.find(s => s.sessionKey === newSession.sessionKey);

            if (!oldSession) return true;

            // Check for significant changes
            if (
                oldSession.ratingKey !== newSession.ratingKey ||
                oldSession.state !== newSession.state ||
                Math.abs((oldSession.viewOffset || 0) - (newSession.viewOffset || 0)) > 5000
            ) {
                return true;
            }
        }

        return false;
    }

    /**
     * Drop sessions that can no longer be verified, so displays do not keep showing them
     */
    clearSessions() {
        if (this.lastSessions.length === 0) return;
        this.lastSessions = [];
        this.lastUpdate = Date.now();
        this.emit('sessions', []);
    }

    /**
     * Delay until the next poll: the normal interval, backing off up to 5 minutes while the
     * server stays unreachable
     */
    getNextDelay() {
        const excess = this.errorCount - this.maxErrors;
        if (excess < 0) return this.pollInterval;
        return Math.max(
            this.pollInterval,
            Math.min(MAX_BACKOFF_MS, this.pollInterval * Math.pow(2, Math.min(excess, 20) + 1))
        );
    }

    /**
     * Schedule next poll
     */
    scheduleNextPoll() {
        if (!this.isRunning) return;

        clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => this.poll(), this.getNextDelay());
    }

    /**
     * Get cached sessions
     */
    getSessions() {
        return {
            sessions: this.lastSessions,
            lastUpdate: this.lastUpdate,
            isActive: this.isRunning,
        };
    }

    /**
     * Force immediate poll
     */
    async forcePoll() {
        if (this.pollTimer) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
        await this.poll();
    }
}

module.exports = JellyfinSessionsPoller;
