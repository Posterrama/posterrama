// A screen without posters: says what to do, lets itself be connected and looks again now and then.
(function () {
    var status = document.getElementById('status');
    var config = {};
    var deviceReady = null;

    // The settings of this screen, not those for all screens
    function identity() {
        try {
            var id = localStorage.getItem('posterrama.device.id');
            return id ? { 'X-Device-Id': id } : {};
        } catch (_) {
            return {};
        }
    }

    async function read(url) {
        var response = await fetch(url, { cache: 'no-store', headers: identity() });
        // Also an answer: Posterrama works, but could not reach the library
        var data = await response.json();
        if (!response.ok && !(data && data.status === 'failed'))
            throw new Error(String(response.status));
        return data;
    }

    function address() {
        var wall = config.wallartMode || {};
        // Moving posters are only given to Cinema
        if (config.cinemaMode)
            return (
                '/get-media?mode=cinema&count=1&sample=1' +
                (wall.gamesOnly ? '&gamesOnly=true' : '&excludeGames=1')
            );
        // Music only comes on a wall
        var music = (wall.enabled && wall.musicMode) || {};
        if (music.enabled && music.displayStyle === 'artist-cards')
            return '/get-music-artists?count=1';
        return (
            '/get-media?count=1&sample=1' +
            (wall.gamesOnly ? '&gamesOnly=true' : '&excludeGames=1') +
            (music.enabled ? '&musicMode=true' : '')
        );
    }

    // What to say, next to the text for a new installation that is in the page itself
    var title = document.getElementById('title');
    var advice = document.getElementById('advice');
    var newTitle = title.textContent;
    var newAdvice = advice.textContent;

    function say(heading, text, line) {
        title.textContent = heading;
        advice.textContent = text;
        status.textContent = line || 'This screen goes on by itself when there are posters.';
    }

    function connected() {
        return (
            (config.mediaServers || []).some(function (server) {
                return server.enabled;
            }) || !!(config.localDirectory && config.localDirectory.enabled)
        );
    }

    async function look() {
        var wait = 15000;
        try {
            // Every time: the settings can change, and may not have been read yet
            config = await read('/get-config');
            window.__serverConfig = config;
            if (window.PosterramaTurn?.follow(config)) return; // The page starts again
            window.PosterramaPower?.update(config);
            // Shows how to connect this screen, when it is not connected yet
            if (window.PosterramaDevice && !deviceReady)
                deviceReady = Promise.resolve(window.PosterramaDevice.init(config));
            var data = await read(address());
            if (Array.isArray(data) && data.length) {
                await deviceReady; // Do not take the card away from who is typing the code
                status.textContent = 'There are posters. Here they come.';
                return setTimeout(function () {
                    location.href = '/' + mode();
                }, 500);
            }
            if (data && data.status === 'building') {
                wait = 5000;
                say('Your library is being read', 'This takes a moment.');
            } else if (connected()) {
                say(
                    'No posters to show',
                    'Your library is connected, but gives no posters. On a computer or phone, open Posterrama and look under Library whether it can be reached and what is chosen.'
                );
            } else say(newTitle, newAdvice);
        } catch (_) {
            say(
                'Waiting for Posterrama',
                'It does not answer now.',
                'This screen goes on by itself when it does.'
            );
        }
        setTimeout(look, wait);
    }

    function mode() {
        if (config.cinemaMode) return 'cinema';
        return config.wallartMode && config.wallartMode.enabled ? 'wallart' : 'screensaver';
    }

    if (!/^(localhost|127\.|\[::1\])/.test(location.host))
        document.getElementById('address').textContent = location.host + '/admin';
    look();
})();
