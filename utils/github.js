const https = require('https');
const semver = require('semver');
const logger = require('./logger');

class GitHubService {
    constructor() {
        this.owner = 'Posterrama';
        this.repo = 'posterrama';
        this.apiUrl = 'api.github.com';
        // GitHub keeps this number when the repository gets another name or owner
        this.repositoryId = 1026289878;
        this.cacheDuration = 5 * 60 * 1000; // 5 minutes
        this.failureDuration = 15 * 60 * 1000; // 15 minutes
        this.cache = {
            data: null,
            timestamp: null,
        };
        // Every visit to the admin asks: do not wait for GitHub again and again when it does not answer
        this.failure = null;
    }

    /**
     * Make a request to GitHub API
     * @param {string} path - API path
     * @param {number} [movesLeft] - How often GitHub may still name another address
     * @returns {Promise<Object>} - Response data
     */
    async makeRequest(path, movesLeft = 3) {
        return new Promise((resolve, reject) => {
            const options = {
                hostname: this.apiUrl,
                path: path,
                method: 'GET',
                headers: {
                    'User-Agent': 'Posterrama-App/1.0',
                    Accept: 'application/vnd.github.v3+json',
                },
            };

            const req = https.request(options, res => {
                if ([301, 308].includes(res.statusCode) && res.headers?.location) {
                    res.resume();
                    const moved = movesLeft > 0 && this.movedTo(res.headers.location);
                    if (moved) return resolve(this.makeRequest(moved, movesLeft - 1));
                    return reject(new Error('GitHub names an address that is not this project'));
                }
                let data = '';

                res.on('data', chunk => {
                    data += chunk;
                });

                res.on('end', () => {
                    try {
                        const response = JSON.parse(data);
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            resolve(response);
                        } else {
                            reject(
                                new Error(
                                    `GitHub API error: ${res.statusCode} - ${response.message || 'Unknown error'}`
                                )
                            );
                        }
                    } catch (error) {
                        reject(new Error(`Failed to parse GitHub API response: ${error.message}`));
                    }
                });
            });

            req.on('error', error => {
                reject(new Error(`GitHub API request failed: ${error.message}`));
            });

            req.setTimeout(10000, () => {
                req.destroy();
                reject(new Error('GitHub API request timeout'));
            });

            req.end();
        });
    }

    /**
     * Where the repository went when it has another name or owner. Updates are not signed, so only an
     * address with the number of this repository counts, never one with just a name.
     * @param {string} location
     * @returns {string|null} The new path
     */
    movedTo(location) {
        const own = `https://${this.apiUrl}/`;
        if (!URL.canParse(location, own)) return null;
        const url = new URL(location, own);
        const ours = `/repositories/${this.repositoryId}`;
        if (url.origin !== new URL(own).origin || url.username || url.password) return null;
        if (url.pathname !== ours && !url.pathname.startsWith(`${ours}/`)) return null;
        return url.pathname + url.search;
    }

    /**
     * Get the latest release from GitHub
     * @param {{again?: boolean}} [options] - again: also ask when it failed a moment ago
     * @returns {Promise<Object>} - Latest release data
     */
    async getLatestRelease({ again = false } = {}) {
        if (!again && this.failure && Date.now() - this.failure.timestamp < this.failureDuration) {
            throw this.failure.error;
        }
        try {
            // Check cache first
            if (
                this.cache.data &&
                this.cache.timestamp &&
                Date.now() - this.cache.timestamp < this.cacheDuration
            ) {
                logger.debug('Returning cached GitHub release data');
                return this.cache.data;
            }

            logger.info('Fetching latest release from GitHub');
            const path = `/repos/${this.owner}/${this.repo}/releases/latest`;
            const release = await this.makeRequest(path);

            // Cache the result
            this.cache = {
                data: release,
                timestamp: Date.now(),
            };
            this.failure = null;

            logger.info(`Latest release fetched: ${release.tag_name}`, {
                version: release.tag_name,
                published: release.published_at,
            });

            return release;
        } catch (error) {
            this.failure = { error, timestamp: Date.now() };
            logger.warn('Failed to fetch latest release from GitHub', {
                error: error.message,
            });
            throw error;
        }
    }

    /**
     * Get all releases from GitHub
     * @param {number} limit - Maximum number of releases to fetch
     * @returns {Promise<Array>} - Array of release data
     */
    async getReleases(limit = 10) {
        try {
            logger.info(`Fetching ${limit} releases from GitHub`);
            const path = `/repos/${this.owner}/${this.repo}/releases?per_page=${limit}`;
            const releases = await this.makeRequest(path);

            logger.info(`Fetched ${releases.length} releases from GitHub`);
            return releases;
        } catch (error) {
            logger.error('Failed to fetch releases from GitHub', {
                error: error.message,
            });
            throw error;
        }
    }

    /**
     * Compare current version with latest release
     * @param {string} currentVersion - Current application version
     * @param {{again?: boolean}} [options] - again: also ask when it failed a moment ago
     * @returns {Promise<Object>} - Comparison result
     */
    async checkForUpdates(currentVersion, options = {}) {
        try {
            const latestRelease = await this.getLatestRelease(options);
            const latestVersion = latestRelease.tag_name.replace(/^v/, ''); // Remove 'v' prefix if present
            const current = currentVersion.replace(/^v/, '');

            const hasUpdate = semver.lt(current, latestVersion);
            const versionDiff = semver.diff(current, latestVersion);

            const result = {
                currentVersion: current,
                latestVersion: latestVersion,
                hasUpdate: hasUpdate,
                updateType: versionDiff, // 'major', 'minor', 'patch', etc.
                releaseUrl: latestRelease.html_url,
                // Always the code itself: the files of a release are programs for Mac and Windows
                downloadUrl: latestRelease.zipball_url,
                releaseNotes: latestRelease.body,
                publishedAt: latestRelease.published_at,
                releaseName: latestRelease.name || latestRelease.tag_name,
            };

            logger.debug('Version comparison completed', {
                current: current,
                latest: latestVersion,
                hasUpdate: hasUpdate,
                updateType: versionDiff,
            });

            return result;
        } catch (error) {
            // Not reaching GitHub is already in the log
            if (error !== this.failure?.error)
                logger.error('Failed to check for updates', { error: error.message });
            throw error;
        }
    }

    /**
     * Get repository information
     * @returns {Promise<Object>} - Repository data
     */
    async getRepositoryInfo() {
        try {
            logger.info('Fetching repository information from GitHub');
            const path = `/repos/${this.owner}/${this.repo}`;
            const repo = await this.makeRequest(path);

            const result = {
                name: repo.name,
                fullName: repo.full_name,
                description: repo.description,
                url: repo.html_url,
                stars: repo.stargazers_count,
                forks: repo.forks_count,
                issues: repo.open_issues_count,
                language: repo.language,
                updatedAt: repo.updated_at,
                license: repo.license?.name || 'Unknown',
            };

            logger.info('Repository information fetched', {
                name: result.name,
                stars: result.stars,
                forks: result.forks,
            });

            return result;
        } catch (error) {
            logger.error('Failed to fetch repository information', {
                error: error.message,
            });
            throw error;
        }
    }

    /**
     * Clear the cache
     */
    clearCache() {
        this.cache = {
            data: null,
            timestamp: null,
        };
        this.failure = null;
        logger.debug('GitHub service cache cleared');
    }
}

module.exports = new GitHubService();
