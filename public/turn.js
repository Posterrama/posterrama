// Turns the whole picture for a screen that hangs on its side (setting displayRotation).
// The page is shown in a frame with width and height swapped, so that everything in it, down to
// vw, vh and media queries, sees a screen that really is upright. The page around that frame stops
// here: nothing runs twice. First script of a display page, and old JavaScript on purpose.
(function () {
    var KEY = 'posterrama-turn'; // Remembered, so that a screen starts turned, also without server
    // Chosen on this screen, and not known to the server yet: that goes before what the server says.
    // With a time in it, it is only tried out, and turns back by itself after that.
    var OWN = 'posterrama-turn-own';
    var TRY = 60 * 1000; // For the page to start again, and the question whether it is right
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

    function keep(turn, own) {
        try {
            localStorage.setItem(KEY, String(turn));
            if (own) localStorage.setItem(OWN, JSON.stringify(own));
            else localStorage.removeItem(OWN);
        } catch (_) {
            /* Checked by who asks */
        }
        return remembered() === turn;
    }

    /** What was chosen here: { turn }, and while it is tried out { turn, until, before, kept } */
    function chosen() {
        try {
            var own = JSON.parse(localStorage.getItem(OWN));
            return own && turnOf(own.turn) === own.turn ? own : null;
        } catch (_) {
            return null;
        }
    }

    /** Also when the clock of the TV was set in the meantime */
    function isOver(own) {
        var left = own.until - Date.now();
        return !(left > 0 && left <= TRY);
    }

    /** As it was before somebody tried another way */
    function putBack(own) {
        return keep(turnOf(own.before), own.kept ? { turn: turnOf(own.before) } : null);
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
    // A picture that is turned the wrong way may not wait for the page inside it, so this one looks
    if (!shell && !preview) {
        var first = chosen();
        if (first && first.until) {
            if (isOver(first)) putBack(first);
            else
                var watch = setInterval(function () {
                    var own = chosen();
                    if (own && own.until && !isOver(own)) return;
                    clearInterval(watch);
                    if (own && own.until && putBack(own)) location.reload();
                }, 250);
        }
    }

    var handedOver = 0;
    function startAgain() {
        (shell ? window.parent : window).location.reload();
    }

    window.PosterramaTurn = {
        now: now,
        // In our own frame, which is no preview
        inside: !!shell,

        /**
         * Do what the settings of this screen say. True when the page starts again for it.
         * @param {{displayRotation?: number}} config - Answer of /get-config
         */
        follow: function (config) {
            // An answer that was on its way while the server heard the new one
            if (Date.now() - handedOver < 5000) return false;
            var own = chosen();
            var next = own ? own.turn : turnOf(config && config.displayRotation);
            if (preview || !config || next === now) return false;
            // Without a memory it would start again for ever
            if (!keep(next, own)) return false;
            startAgain();
            return true;
        },

        /** What was chosen on this screen and is not at the server yet: { turn, until } or null */
        chosen: function () {
            return preview ? null : chosen();
        },

        /** Turns at once, and back again unless somebody says that it is right. False when it cannot. */
        tryOut: function (turn) {
            var own = chosen();
            if (preview || turnOf(turn) !== turn) return false;
            var trial = { turn: turn, until: Date.now() + TRY, before: now, kept: !!own };
            if (!keep(turn, trial)) return false;
            startAgain();
            return true;
        },

        /** Somebody sees the question now, and has this long. Answers until when. */
        ask: function (time) {
            var own = chosen();
            if (!own || !own.until) return 0;
            own.until = Date.now() + time;
            keep(own.turn, own);
            return own.until;
        },

        /** It is right: it stays like this, also without the server */
        confirm: function () {
            keep(now, { turn: now });
        },

        /** It is not right */
        undo: function () {
            var own = chosen();
            if (own && own.until && putBack(own)) startAgain();
        },

        /** The server knows it, and says from now on how it is turned */
        handOver: function () {
            var own = chosen();
            if (!own || own.until) return;
            keep(now, null);
            handedOver = Date.now();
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
