/**
 * Client Debug Viewer - Standalone component for live troubleshooting
 * Can be injected into any mode (screensaver, wallart, cinema)
 *
 * Usage: Add <script src="/debug-viewer.js"></script> to HTML
 * Or inject via config flag: clientDebugViewer.enabled = true
 */

(function initDebugViewer() {
    'use strict';

    // Prevent double initialization
    if (window.__debugViewerInitialized) return;
    // The preview in the admin shows the look, not what happens behind it
    if (new URLSearchParams(window.location.search).get('preview') === '1') return;
    window.__debugViewerInitialized = true;

    const MAX_LOGS = 150;
    const STORAGE_KEY = 'posterrama_debug_logs';

    // Initialize debug log storage
    window.__debugLogs = window.__debugLogs || [];

    // Override or enhance window.debugLog
    const originalDebugLog = window.debugLog;
    window.debugLog = function (message, data) {
        try {
            const timestamp = new Date().toISOString();
            const timeShort = timestamp.substring(11, 23); // HH:MM:SS.mmm
            const entry = {
                time: timestamp,
                timeShort: timeShort,
                message: message,
                data: data,
                url: window.location.href,
            };

            // Always add to in-memory array
            window.__debugLogs.push(entry);
            if (window.__debugLogs.length > MAX_LOGS) {
                window.__debugLogs.shift();
            }

            // Try localStorage but don't fail if unavailable
            try {
                const stored = localStorage.getItem(STORAGE_KEY);
                let logs = stored ? JSON.parse(stored) : [];
                logs.push(entry);
                if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS);
                localStorage.setItem(STORAGE_KEY, JSON.stringify(logs));
            } catch (_) {
                // localStorage unavailable - rely on in-memory
            }

            // Update on-screen debug viewer if it exists
            if (window.__updateDebugViewer) {
                window.__updateDebugViewer();
            }

            // Also log to console
            console.log('[DEBUG]', timeShort, message, data || '');

            // Call original debugLog if it existed
            if (originalDebugLog && originalDebugLog !== window.debugLog) {
                originalDebugLog(message, data);
            }
        } catch (e) {
            console.error('[DEBUG] Logger failed:', e.message);
        }
    };

    // Log initialization
    window.debugLog('DEBUG_VIEWER_COMPONENT_LOADED', {
        timestamp: Date.now(),
        mode: window.location.pathname,
        userAgent: navigator.userAgent.substring(0, 50),
    });

    const STYLE = `
        #debug-viewer { position: fixed; z-index: 2147483647; right: 2vmin; bottom: 2vmin; box-sizing: border-box;
            width: min(560px, 96vw); height: min(46vh, 520px); display: flex; flex-direction: column;
            border: 1px solid #352d27; border-radius: 8px; background: rgb(12 10 9 / 92%); color: #f5eee1;
            font: 14px/1.4 Archivo, system-ui, sans-serif; cursor: auto; text-align: left; }
        #debug-viewer[hidden] { display: none; }
        #debug-viewer header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #352d27; }
        #debug-viewer header span { flex: 1; color: #b8ad9d; }
        #debug-viewer button { min-height: 36px; padding: 0 14px; border: 1px solid #352d27; border-radius: 6px;
            background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
        #debug-viewer button:hover, #debug-viewer button:focus-visible { border-color: #ff8a5c; outline: none; }
        #debug-viewer ol { flex: 1; overflow-y: auto; margin: 0; padding: 0 12px; list-style: none;
            font: 12px/1.5 ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
        #debug-viewer li { padding: 6px 0; border-bottom: 1px solid #352d27; }
        #debug-viewer li b { color: #ff8a5c; }
        #debug-viewer li.wrong b { color: #ff6f7d; }
        #debug-viewer time { color: #b8ad9d; }`;

    const make = (tag, props = {}, ...children) => {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    };
    const asText = log =>
        log.data === undefined ? '' : `\n${JSON.stringify(log.data, null, 2) ?? ''}`;

    // A panel in the corner, so that the posters behind it can still be seen
    function createDebugViewerUI() {
        if (document.getElementById('debug-viewer')) return;

        const count = make('span', { textContent: 'Nothing yet' });
        const list = make('ol');
        const copyButton = make('button', { type: 'button', textContent: 'Copy' });
        const closeButton = make('button', { type: 'button', textContent: 'Close' });
        const viewer = make(
            'div',
            { id: 'debug-viewer', hidden: true },
            make('header', {}, count, copyButton, closeButton),
            list
        );
        document.head.append(make('style', { textContent: STYLE }));
        document.body.append(viewer);

        window.__updateDebugViewer = () => {
            if (viewer.hidden) return;
            const total = window.__debugLogs.length;
            const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
            count.textContent = total === 1 ? '1 line' : `${total} lines`;
            // As text: titles from a library are in here too
            list.replaceChildren(
                ...window.__debugLogs
                    .slice(-100)
                    .map(log =>
                        make(
                            'li',
                            { className: /ERROR|FAIL/.test(log.message) ? 'wrong' : '' },
                            make('time', { textContent: log.timeShort }),
                            ' ',
                            make('b', { textContent: log.message }),
                            asText(log)
                        )
                    )
            );
            if (atEnd) list.scrollTop = list.scrollHeight;
        };

        const said = text => {
            copyButton.textContent = text;
            setTimeout(() => (copyButton.textContent = 'Copy'), 2000);
        };
        copyButton.addEventListener('click', async event => {
            event.stopPropagation();
            const text = window.__debugLogs
                .map(log => `${log.time} ${log.message}${asText(log)}`)
                .join('\n\n');
            try {
                await navigator.clipboard.writeText(text);
                said('Copied');
            } catch (_) {
                // Over plain http the clipboard API is missing
                const area = make('textarea', { value: text });
                area.style.cssText = 'position:fixed;opacity:0';
                document.body.append(area);
                area.select();
                said(document.execCommand('copy') ? 'Copied' : 'Not possible here');
                area.remove();
            }
        });
        closeButton.addEventListener('click', event => {
            event.stopPropagation();
            viewer.hidden = true;
        });

        setTimeout(() => {
            viewer.hidden = false;
            window.__updateDebugViewer();
        }, 2000);
    }

    // Initialize UI when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', createDebugViewerUI);
    } else {
        createDebugViewerUI();
    }

    // Expose API for manual control
    window.PosterramaDebugViewer = {
        show: function () {
            const viewer = document.getElementById('debug-viewer');
            if (viewer) {
                viewer.hidden = false;
                if (window.__updateDebugViewer) window.__updateDebugViewer();
            }
        },
        hide: function () {
            const viewer = document.getElementById('debug-viewer');
            if (viewer) viewer.hidden = true;
        },
        clear: function () {
            window.__debugLogs = [];
            localStorage.removeItem(STORAGE_KEY);
            if (window.__updateDebugViewer) window.__updateDebugViewer();
        },
        getLogs: function () {
            return window.__debugLogs || [];
        },
    };

    console.log(
        '[PosterramaDebugViewer] Initialized. Use PosterramaDebugViewer.show() to open viewer.'
    );
})();
