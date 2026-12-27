/**
 * Admin Logs Viewer
 * Real-time log viewer with filtering, search and export. The newest entry is at the top.
 * It only loads and streams while it is on screen, so it costs nothing on other admin pages.
 */

const LEVELS_SHOWN = {
    ERROR: ['ERROR', 'FATAL'],
    WARN: ['ERROR', 'FATAL', 'WARN'],
    INFO: ['ERROR', 'FATAL', 'WARN', 'INFO'],
    DEBUG: ['ERROR', 'FATAL', 'WARN', 'INFO', 'DEBUG', 'TRACE'],
};

// Within this distance from the top the list counts as "following the newest entry"
const TOP_MARGIN = 50;

class LogsViewer {
    constructor(containerId) {
        this.container = document.getElementById(containerId);
        if (!this.container) {
            console.error(`Container #${containerId} not found`);
            return;
        }

        // State
        this.logs = [];
        this.filteredLogs = [];
        this.maxLogs = 1000;
        this.autoScroll = true;
        this.isPaused = false;
        this.unreadCount = 0;
        this.currentLevel = 'ALL';
        this.searchTerm = '';
        this.expanded = new WeakSet(); // log entries that are folded open
        this.running = false;
        this.eventSource = null;
        this.reconnectTimer = null;
        this.renderTimer = null;

        this.render();
        this.attachEventListeners();
        this.updateButtonStates();
        this.watchVisibility();
    }

    /** Run only while the viewer is on screen. */
    watchVisibility() {
        if (typeof IntersectionObserver !== 'function') {
            this.start();
            return;
        }
        this.visibility = new IntersectionObserver(entries => {
            if (entries[entries.length - 1].isIntersecting) this.start();
            else this.stop();
        });
        this.visibility.observe(this.container);
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.loadHistoricalLogs();
        this.connectSSE();
    }

    stop() {
        this.running = false;
        clearTimeout(this.reconnectTimer);
        clearTimeout(this.renderTimer);
        this.renderTimer = null;
        this.eventSource?.close();
        this.eventSource = null;
    }

    destroy() {
        this.stop();
        this.visibility?.disconnect();
        document.removeEventListener('keydown', this.onKeyDown);
    }

    $(name) {
        return this.container.querySelector(`#logs-${name}`);
    }

    render() {
        this.container.innerHTML = `
            <div class="lv">
                <div class="lv-toolbar" role="group" aria-label="Log controls">
                    <div class="lv-search">
                        <i class="fas fa-search" aria-hidden="true"></i>
                        <input type="text" id="logs-search" placeholder="Search logs…"
                               aria-label="Search logs" autocomplete="off" spellcheck="false">
                        <button type="button" class="lv-clear" id="logs-search-clear"
                                title="Clear search" aria-label="Clear search" hidden>
                            <i class="fas fa-times" aria-hidden="true"></i>
                        </button>
                    </div>
                    <select class="lv-level" id="logs-level-filter" aria-label="Lowest log level shown">
                        <option value="ALL">All levels</option>
                        <option value="ERROR">Errors only</option>
                        <option value="WARN">Warnings and up</option>
                        <option value="INFO">Info and up</option>
                        <option value="DEBUG">Debug and up</option>
                    </select>
                    <div class="lv-actions">
                        <button type="button" class="lv-btn" id="logs-auto-scroll"
                                title="Keep the newest entry in view" aria-label="Follow newest">
                            <i class="fas fa-arrow-up" aria-hidden="true"></i>
                            <span>Follow</span>
                        </button>
                        <button type="button" class="lv-btn" id="logs-pause">
                            <i class="fas fa-pause" aria-hidden="true"></i>
                            <span>Pause</span>
                        </button>
                        <button type="button" class="lv-btn" id="logs-export-txt"
                                title="Download the logs with diagnostics" aria-label="Export logs">
                            <i class="fas fa-file-download" aria-hidden="true"></i>
                            <span>Export</span>
                        </button>
                    </div>
                    <div class="lv-info">
                        <span id="logs-status" class="lv-status" role="status">Connecting…</span>
                        <span><span id="logs-count">0</span> entries</span>
                        <span id="logs-unread-badge" hidden>
                            <span class="lv-unread" id="logs-unread-count">0</span> new
                        </span>
                    </div>
                </div>
                <div class="lv-list" id="logs-display" tabindex="0" role="region" aria-label="Log entries">
                    <div class="lv-empty">
                        <i class="fas fa-spinner fa-spin" aria-hidden="true"></i>
                        <p>Loading logs…</p>
                    </div>
                </div>
            </div>
        `;
    }

    attachEventListeners() {
        // Search
        this.$('search').addEventListener('input', e => this.setSearch(e.target.value));
        this.$('search-clear').addEventListener('click', () => {
            this.setSearch('');
            this.$('search').focus();
        });

        // Level filter
        this.$('level-filter').addEventListener('change', e => {
            this.currentLevel = e.target.value;
            this.applyFilters();
        });

        // Follow the newest entry
        this.$('auto-scroll').addEventListener('click', () => {
            this.setAutoScroll(!this.autoScroll);
            if (this.autoScroll) this.$('display').scrollTop = 0;
        });

        this.$('pause').addEventListener('click', () => this.togglePause());
        this.$('export-txt').addEventListener('click', () => this.exportLogs('txt'));

        // Keyboard shortcuts, only while the viewer is in use
        this.onKeyDown = e => {
            if (!this.running || e.ctrlKey || e.metaKey || e.altKey) return;
            if (document.querySelector('.modal-overlay.open')) return;
            if (e.key === 'Escape' && e.target === this.$('search')) {
                this.setSearch('');
            } else if (e.key === ' ' && !e.target.closest?.('input, textarea, select, button, a')) {
                if (e.target.closest?.('.lv-summary')) return;
                e.preventDefault();
                this.togglePause();
            }
        };
        document.addEventListener('keydown', this.onKeyDown);

        // Scrolling away from the top stops following, returning to it resumes
        const list = this.$('display');
        list.addEventListener('scroll', () => {
            const atTop = list.scrollTop <= TOP_MARGIN;
            if (atTop !== this.autoScroll) this.setAutoScroll(atTop);
        });

        // Fold entries open and closed
        const toggle = summary => {
            const log = this.shown[Number(summary.parentElement.dataset.index)];
            const open = !this.expanded.has(log);
            if (open) this.expanded.add(log);
            else this.expanded.delete(log);
            summary.setAttribute('aria-expanded', String(open));
            summary.nextElementSibling.hidden = !open;
        };
        list.addEventListener('click', e => {
            const summary = e.target.closest('.lv-summary');
            if (summary && !window.getSelection()?.toString()) toggle(summary);
        });
        list.addEventListener('keydown', e => {
            const summary = e.target.closest('.lv-summary');
            if (summary && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                toggle(summary);
            }
        });
    }

    setSearch(term) {
        const input = this.$('search');
        if (input.value !== term) input.value = term;
        this.searchTerm = term;
        this.$('search-clear').hidden = !term;
        this.applyFilters();
    }

    setAutoScroll(on) {
        this.autoScroll = on;
        if (on) {
            this.unreadCount = 0;
            this.updateUnreadBadge();
        }
        this.updateButtonStates();
    }

    async loadHistoricalLogs() {
        try {
            const response = await fetch('/api/admin/logs?limit=1000');
            const data = response.ok ? await response.json() : null;
            if (!data?.success || !Array.isArray(data.logs)) {
                throw new Error(`HTTP ${response.status}`);
            }
            this.logs = data.logs;
            this.applyFilters();
        } catch (error) {
            console.error('Failed to load historical logs:', error);
            this.updateStatus('error', 'Failed to load logs');
            this.applyFilters();
        }
    }

    connectSSE() {
        this.eventSource?.close();
        const source = new EventSource('/api/admin/logs/stream');
        this.eventSource = source;

        source.onopen = () => this.updateStatus('connected', 'Connected');
        source.onmessage = event => {
            try {
                const message = JSON.parse(event.data);
                if (message.type === 'connected') this.updateStatus('connected', 'Connected');
                else if (message.type === 'log') this.addLog(message.data);
            } catch (error) {
                console.error('Error parsing SSE message:', error);
            }
        };
        source.onerror = () => {
            source.close();
            if (!this.running) return;
            this.updateStatus('error', 'Connection lost, reconnecting…');
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(() => this.connectSSE(), 5000);
        };
    }

    addLog(log) {
        if (this.isPaused) return;

        this.logs.push(log);
        if (this.logs.length > this.maxLogs) this.logs.shift();

        if (!this.autoScroll) {
            this.unreadCount++;
            this.updateUnreadBadge();
        }

        // Logs can arrive in bursts: draw at most a few times per second
        if (!this.renderTimer) {
            this.renderTimer = setTimeout(() => {
                this.renderTimer = null;
                this.applyFilters();
            }, 200);
        }
    }

    applyFilters() {
        const levels = LEVELS_SHOWN[this.currentLevel];
        const term = this.searchTerm.toLowerCase();
        this.filteredLogs = this.logs.filter(
            log =>
                (!levels || levels.includes(log.level)) &&
                (!term ||
                    String(log.message ?? '')
                        .toLowerCase()
                        .includes(term) ||
                    String(log.level).toLowerCase().includes(term))
        );
        this.renderLogs();
    }

    renderLogs() {
        const list = this.$('display');
        this.shown = this.filteredLogs.slice().reverse(); // newest first
        this.$('count').textContent = this.shown.length;

        if (!this.shown.length) {
            list.innerHTML = `
                <div class="lv-empty">
                    <i class="fas fa-inbox" aria-hidden="true"></i>
                    <p>No logs to display</p>
                </div>`;
            return;
        }

        const focused = document.activeElement?.closest?.('.lv-summary')
            ? this.focusedLog(list)
            : null;
        const heightBefore = list.scrollHeight;
        const topBefore = list.scrollTop;

        list.innerHTML = this.shown.map((log, index) => this.entryHtml(log, index)).join('');

        // Follow the newest entry, or keep what is being read in place
        list.scrollTop = this.autoScroll
            ? 0
            : Math.max(0, topBefore + list.scrollHeight - heightBefore);
        if (focused) {
            const index = this.shown.indexOf(focused);
            list.children[index]?.querySelector('.lv-summary').focus({ preventScroll: true });
        }
        this.drawn = this.shown;
    }

    focusedLog(list) {
        const entry = document.activeElement.closest('.lv-entry');
        return entry && list.contains(entry) ? this.drawn?.[Number(entry.dataset.index)] : null;
    }

    entryHtml(log, index) {
        const esc = value => this.escapeHtml(value);
        const date = new Date(log.timestamp);
        const valid = !Number.isNaN(date.getTime());
        const time = valid
            ? date.toLocaleTimeString('en-GB', {
                  hour12: false,
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  fractionalSecondDigits: 3,
              })
            : '—';
        const message = String(log.message ?? '');
        const open = this.expanded.has(log);

        // Everything else in the entry. Numeric keys are characters of a string that was logged.
        const details = [
            ['Timestamp', valid ? date.toISOString() : log.timestamp],
            ['Level', log.level],
            ['Message', message],
            ...Object.entries(log).filter(
                ([key, value]) =>
                    !['timestamp', 'level', 'message'].includes(key) &&
                    value !== undefined &&
                    value !== null &&
                    !/^\d+$/.test(key)
            ),
        ]
            .map(([key, value]) => {
                const text = typeof value === 'object' ? JSON.stringify(value, null, 2) : value;
                return `<div><strong>${esc(key)}:</strong> ${esc(text)}</div>`;
            })
            .join('');

        return `
            <div class="lv-entry" data-level="${esc(log.level)}" data-index="${index}">
                <div class="lv-summary" role="button" tabindex="0" aria-expanded="${open}">
                    <i class="fas fa-chevron-right" aria-hidden="true"></i>
                    <span class="lv-time">${esc(time)}</span>
                    <span class="lv-badge">${esc(log.level)}</span>
                    <span class="lv-message">${esc(message.split('\n')[0])}</span>
                </div>
                <div class="lv-details"${open ? '' : ' hidden'}>${details}</div>
            </div>`;
    }

    togglePause() {
        this.isPaused = !this.isPaused;
        this.updateButtonStates();
        // Pick up what was logged in the meantime
        if (!this.isPaused) this.loadHistoricalLogs();
    }

    updateButtonStates() {
        const follow = this.$('auto-scroll');
        follow.classList.toggle('active', this.autoScroll);
        follow.setAttribute('aria-pressed', String(this.autoScroll));

        const pause = this.$('pause');
        const label = this.isPaused ? 'Resume' : 'Pause';
        pause.classList.toggle('active', this.isPaused);
        pause.title = `${label} (Space)`;
        pause.setAttribute('aria-label', label);
        pause.querySelector('i').className = `fas fa-${this.isPaused ? 'play' : 'pause'}`;
        pause.querySelector('span').textContent = label;
    }

    updateStatus(type, message) {
        const status = this.$('status');
        status.dataset.state = type;
        status.textContent = message;
    }

    updateUnreadBadge() {
        this.$('unread-badge').hidden = this.unreadCount === 0;
        this.$('unread-count').textContent = this.unreadCount;
    }

    async exportLogs(format) {
        try {
            const response = await fetch(`/api/admin/logs/download?format=${format}`);
            if (!response.ok) throw new Error('Export failed');

            const blob = await response.blob();
            const downloadUrl = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = downloadUrl;

            // Use descriptive filenames
            const date = new Date().toISOString().split('T')[0];
            a.download =
                format === 'json'
                    ? `posterrama-logs-${date}.json`
                    : `posterrama-diagnostics-${date}.txt`;

            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(downloadUrl);
        } catch (error) {
            console.error('Export failed:', error);
            this.updateStatus('error', 'Export failed');
        }
    }

    escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }
}

// One viewer per page
(function () {
    const init = () => {
        if (!window.logsViewer && document.getElementById('logs-viewer-container')) {
            window.logsViewer = new LogsViewer('logs-viewer-container');
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
