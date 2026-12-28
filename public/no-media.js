// A screen without posters: says what to do, lets itself be connected and looks again now and then.
(function () {
    var status = document.getElementById('status');
    var config = {};

    async function read(url) {
        var response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
    }

    function address() {
        var wall = config.wallartMode || {};
        var music = wall.musicMode || {};
        if (music.enabled && music.displayStyle === 'artist-cards')
            return '/get-music-artists?count=1';
        return (
            '/get-media?count=1' +
            (wall.gamesOnly ? '&gamesOnly=true' : '&excludeGames=1') +
            (music.enabled ? '&musicMode=true' : '')
        );
    }

    async function look() {
        var wait = 15000;
        try {
            var data = await read(address());
            if (Array.isArray(data) && data.length) {
                status.textContent = 'There are posters. Here they come.';
                return setTimeout(function () {
                    location.href = '/' + mode();
                }, 500);
            }
            var building = data && data.status === 'building';
            if (building) wait = 5000;
            status.textContent = building
                ? 'Your library is being read. This takes a moment.'
                : 'This screen goes on by itself when there are posters.';
        } catch (_) {
            status.textContent = 'Posterrama does not answer. Trying again.';
        }
        setTimeout(look, wait);
    }

    function mode() {
        if (config.cinemaMode) return 'cinema';
        return config.wallartMode && config.wallartMode.enabled ? 'wallart' : 'screensaver';
    }

    (async function () {
        if (!/^(localhost|127\.|\[::1\])/.test(location.host))
            document.getElementById('address').textContent = location.host + '/admin';
        try {
            config = await read('/get-config');
            window.__serverConfig = config;
            window.PosterramaPower?.update(config);
            // Shows how to connect this screen, when it is not connected yet
            if (window.PosterramaDevice) await window.PosterramaDevice.init(config);
        } catch (_) {
            /* looks again below */
        }
        look();
    })();
})();
