/**
 * Promo Box Overlay
 * Injects promotional content as an overlay on top of any display mode
 * when config.promoBoxEnabled is true (typically on port 4001 promo site)
 */

(function () {
    'use strict';

    // Only inject if we haven't already
    if (window.__promoBoxInjected) {
        return;
    }
    window.__promoBoxInjected = true;

    console.debug('[Promo Overlay] Initializing promo-box overlay');

    const COMMAND =
        'curl -fsSL https://raw.githubusercontent.com/Posterrama/posterrama/main/install.sh | bash';

    function addCard() {
        const card = document.createElement('main');
        card.id = 'promo-card';
        card.innerHTML = `
            <div class="promo-mark"><img src="/icons/posterrama-icon.svg?v=4" alt="" />Posterrama</div>
            <h1>Your films on the wall</h1>
            <p>What you see here is Posterrama at work: posters of your own films, series, music and games on every screen in the house. Free, and it runs on your own computer.</p>
            <a href="https://github.com/Posterrama/posterrama" target="_blank" rel="noopener noreferrer">Get it on GitHub</a>
            <div class="promo-install"><code tabindex="0">${COMMAND}</code><button type="button">Copy</button></div>`;
        const button = card.querySelector('button');
        button.addEventListener('click', async () => {
            const copied = await copy(COMMAND);
            button.textContent = copied ? 'Copied' : 'Not copied';
            setTimeout(() => (button.textContent = 'Copy'), 2000);
        });
        document.body.append(card);
    }

    async function copy(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (_) {
            // Pages without https have no clipboard
            const area = document.createElement('textarea');
            area.value = text;
            document.body.append(area);
            area.select();
            const done = document.execCommand('copy');
            area.remove();
            return done;
        }
    }

    /**
     * Initialize overlay when DOM is ready
     */
    function init() {
        document.body.classList.add('promo-site');
        addCard();

        // Poll for mode changes on promo site (since BroadcastChannel doesn't work cross-origin)
        let lastKnownMode = null;
        const checkModeChange = async () => {
            try {
                const resp = await fetch('/get-config?_t=' + Date.now(), { cache: 'no-cache' });
                if (!resp.ok) return;
                const cfg = await resp.json();

                const currentMode = cfg.cinemaMode
                    ? 'cinema'
                    : cfg.wallartMode?.enabled
                      ? 'wallart'
                      : 'screensaver';

                // Detect current page mode
                const pathname = window.location.pathname;
                const pageMode = pathname.includes('/cinema')
                    ? 'cinema'
                    : pathname.includes('/wallart')
                      ? 'wallart'
                      : 'screensaver';

                // If this is the first check, just store the mode
                if (lastKnownMode === null) {
                    lastKnownMode = currentMode;
                    return;
                }

                // If config mode changed and doesn't match page, navigate
                if (currentMode !== lastKnownMode && currentMode !== pageMode) {
                    console.log(
                        `[Promo] Mode changed from ${lastKnownMode} to ${currentMode}, navigating...`
                    );
                    lastKnownMode = currentMode;

                    // Use Core.navigateToMode if available, otherwise manual redirect
                    if (
                        window.PosterramaCore &&
                        typeof window.PosterramaCore.navigateToMode === 'function'
                    ) {
                        window.PosterramaCore.navigateToMode(currentMode);
                    } else {
                        const modeUrls = {
                            cinema: '/cinema.html',
                            wallart: '/wallart.html',
                            screensaver: '/screensaver.html',
                        };
                        window.location.href = modeUrls[currentMode] || '/';
                    }
                }

                lastKnownMode = currentMode;
            } catch (e) {
                console.warn('[Promo] Mode check failed:', e);
            }
        };

        // Check every 2 seconds for mode changes
        setInterval(checkModeChange, 2000);
        // Initial check after short delay to let config load
        setTimeout(checkModeChange, 500);

        console.debug('[Promo Overlay] Initialization complete');
    }

    // Run when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
