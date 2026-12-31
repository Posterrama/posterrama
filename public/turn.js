// Turns the whole picture for a screen that hangs on its side (setting displayRotation).
// The page is shown in a frame with width and height swapped, so that everything in it, down to
// vw, vh and media queries, sees a screen that really is upright. The page around that frame stops
// here: nothing runs twice. First script of a display page, and old JavaScript on purpose.
(function () {
    var KEY = 'posterrama-turn'; // Remembered, so that a screen starts turned, also without server
    var TURNS = { 90: 'left:100vw;top:0', 180: 'left:100vw;top:100vh', 270: 'left:0;top:100vh' };

    function turnOf(value) {
        return TURNS[value] ? Number(value) : 0;
    }

    function remembered() {
        try {
            return turnOf(localStorage.getItem(KEY));
        } catch (_) {
            return 0;
        }
    }

    var framed = window.parent !== window;
    var shell = null;
    try {
        shell = (framed && window.parent.__posterramaShell) || null;
    } catch (_) {
        /* In a page of somebody else */
    }
    var preview = !shell && (framed || /[?&]preview=1(&|$)/.test(location.search));
    var now = shell ? shell.turn : 0;

    window.PosterramaTurn = {
        now: now,
        // In our own frame, which is no preview
        inside: !!shell,

        /**
         * Do what the settings of this screen say. True when the page starts again for it.
         * @param {{displayRotation?: number}} config - Answer of /get-config
         */
        follow: function (config) {
            var next = turnOf(config && config.displayRotation);
            if (preview || !config || next === now) return false;
            try {
                localStorage.setItem(KEY, String(next));
            } catch (_) {
                /* Checked below */
            }
            // Without a memory it would start again for ever
            if (remembered() !== next) return false;
            (shell ? window.parent : window).location.reload();
            return true;
        },
    };

    if (shell) {
        // The browser still tells how the screen itself hangs
        var real = window.screen && window.screen.orientation;
        if (now !== 180 && real && real.type) {
            var upright = real.type.indexOf('portrait') === 0;
            var orientation = {
                type: upright ? 'landscape-primary' : 'portrait-primary',
                angle: now,
                addEventListener: function () {},
                removeEventListener: function () {},
            };
            try {
                Object.defineProperty(window.screen, 'orientation', { value: orientation });
            } catch (_) {
                /* The size of the page tells it too */
            }
        }
        return;
    }

    now = preview ? 0 : remembered();
    window.PosterramaTurn.now = now;
    if (!now) return;

    window.__posterramaShell = { turn: now };
    var size = now === 180 ? 'width:100vw;height:100vh' : 'width:100vh;height:100vw';
    // <plaintext> makes the browser read the rest of this page as text instead of running it
    document.write(
        '<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}' +
            '#turned{position:fixed;border:0;' +
            size +
            ';' +
            TURNS[now] +
            ';transform-origin:0 0;transform:rotate(' +
            now +
            'deg)}</style></head><body><iframe id="turned" title="Posterrama"' +
            ' allow="autoplay; fullscreen; encrypted-media; screen-wake-lock"></iframe>' +
            '<plaintext style="display:none">'
    );
    var frame = document.getElementById('turned');
    // The keys of a remote control go to the picture
    var focus = function () {
        if (frame.contentWindow) frame.contentWindow.focus();
    };
    frame.onload = focus;
    window.addEventListener('focus', focus);
    // Browsers do not show a page inside itself, hence the addition
    var address =
        location.pathname + (location.search ? location.search + '&' : '?') + 'turned=' + now;
    frame.src = address;
    // A page that starts again while this one was still empty can get the empty one back from the
    // browser. Nobody is there to notice a black screen, so it looks for itself.
    setInterval(function () {
        try {
            if (frame.contentWindow.location.href === 'about:blank')
                frame.contentWindow.location.replace(address);
        } catch (_) {
            /* An error page of the browser: core.js and the app see to that */
        }
    }, 5000);
})();
