// The page at the address of Posterrama. A screen that only knows this address must end up at its
// posters by itself, also when it starts before the server; a person has time to choose something else.
(function () {
    var SECONDS = 8;
    var query = location.search;
    var asked = new URLSearchParams(query);
    var go = document.getElementById('posters');
    var soon = document.getElementById('soon');
    var stays = document.body.dataset.stay === 'true';
    var timer;

    function count(left) {
        if (!left) return location.replace(go.href);
        var text = 'The posters start in ' + left + (left === 1 ? ' second.' : ' seconds.');
        soon.hidden = false;
        soon.querySelector('span').textContent = text;
        // Read aloud once, not every second
        if (left === SECONDS) document.getElementById('told').textContent = text;
        timer = setTimeout(count, 1000, left - 1);
    }

    soon.querySelector('button').addEventListener('click', function () {
        clearTimeout(timer);
        soon.hidden = true;
        document.getElementById('told').textContent = '';
        go.focus();
    });

    async function start(wait) {
        try {
            var response = await fetch('/get-config?_t=' + Date.now(), { cache: 'no-store' });
            if (!response.ok) throw new Error(String(response.status));
            var config = await response.json();
            var mode = config.cinemaMode
                ? 'cinema'
                : config.wallartMode && config.wallartMode.enabled
                  ? 'wallart'
                  : 'screensaver';
            // The query can hold the code that connects a screen
            go.href = '/' + mode + query;
            // The public site and a screen that connects have nothing to choose here
            if (config.promoBoxEnabled || asked.has('pair')) return location.replace(go.href);
            if (!stays) count(SECONDS);
        } catch (_) {
            setTimeout(start, wait, Math.min(wait * 2, 60000));
        }
    }
    start(5000);

    if ('serviceWorker' in navigator)
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js').catch(function () {});
        });
})();
