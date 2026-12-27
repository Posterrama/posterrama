// Light or dark, before the page is drawn: the choice made here, else that of the device.
(function () {
    var light = window.matchMedia('(prefers-color-scheme: light)');
    function choice() {
        try {
            return localStorage.getItem('posterrama:theme') || 'auto';
        } catch (_) {
            return 'auto';
        }
    }
    function apply() {
        var now = choice();
        var theme = now === 'auto' ? (light.matches ? 'light' : 'dark') : now;
        document.documentElement.dataset.theme = theme;
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = theme === 'light' ? '#ffffff' : '#0c0a09';
    }
    window.posterramaTheme = {
        get: choice,
        set: function (value) {
            try {
                localStorage.setItem('posterrama:theme', value);
            } catch (_) {
                /* private window: only for this page */
                document.documentElement.dataset.theme = value === 'auto' ? 'dark' : value;
                return;
            }
            apply();
        },
    };
    light.addEventListener('change', apply);
    window.addEventListener('storage', apply);
    document.addEventListener('DOMContentLoaded', apply);
    apply();
})();
