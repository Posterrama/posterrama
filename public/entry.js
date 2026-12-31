// For the pages around the admin (welcome, login, setup, messages): the wall of posters and a few helpers.
(function () {
    var LANES = 4;
    var EACH = 6;

    /** The own library on the wall; the sign of Posterrama when there is none yet */
    async function wall() {
        var box = document.querySelector('.posters-wall');
        if (!box) return;
        var posters = [];
        try {
            var many = LANES * EACH * 2;
            var response = await fetch('/get-media?count=' + many + '&sample=' + many);
            var list = response.ok ? await response.json() : [];
            if (Array.isArray(list))
                posters = list
                    .filter(function (item, i, all) {
                        var same = function (other) {
                            return other.title === item.title;
                        };
                        return item.posterUrl && all.findIndex(same) === i;
                    })
                    .map(function (item) {
                        return item.posterUrl;
                    })
                    .slice(0, LANES * EACH);
        } catch (_) {
            /* no server or no library: the sign */
        }
        if (posters.length < LANES * 2) {
            box.classList.add('bare');
            box.innerHTML =
                '<svg viewBox="0 0 512 512" fill="none" stroke-width="38.6" aria-hidden="true"><circle cx="278" cy="212" r="164" stroke="#e8432a"/><circle cx="278" cy="212" r="126" stroke="#ffc95c"/><circle cx="278" cy="212" r="88" stroke="#2f8f8a"/><circle cx="278" cy="212" r="50" stroke="#f5eee1"/><path d="M114 212V999" stroke="#e8432a"/><path d="M152 212V999" stroke="#ffc95c"/><path d="M190 212V999" stroke="#2f8f8a"/><path d="M228 212V999" stroke="#f5eee1"/><circle cx="278" cy="212" r="31.5" fill="#e8432a"/></svg>';
            return;
        }
        for (var lane = 0; lane < LANES; lane++) {
            var column = document.createElement('div');
            column.className = 'lane';
            var mine = posters.filter(function (_, i) {
                return i % LANES === lane;
            });
            // Few posters: repeat them until a lane is higher than the wall
            while (mine.length < EACH) mine = mine.concat(mine).slice(0, EACH);
            mine.concat(mine).forEach(function (url) {
                var image = new Image();
                image.src =
                    url.includes('/image?') && !/[?&]width=/.test(url) ? url + '&width=400' : url;
                image.alt = '';
                image.decoding = 'async';
                column.append(image);
            });
            box.append(column);
        }
    }

    /** Says what is wrong below the form, or nothing */
    function problem(form, text) {
        var box = form.querySelector('.error');
        box.textContent = text || '';
        box.hidden = !text;
    }

    /** What is not filled in right, said by the page and not in a balloon of the browser */
    document.addEventListener(
        'submit',
        function (event) {
            var form = event.target;
            var wrong = Array.prototype.find.call(form.elements, function (one) {
                return one.willValidate && !one.validity.valid;
            });
            if (!wrong) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            var label = wrong.labels && wrong.labels[0] ? wrong.labels[0].textContent.trim() : '';
            var text = 'This is not right yet';
            if (wrong.validity.valueMissing) text = 'Fill this in';
            else if (wrong.validity.tooShort || wrong.minLength > wrong.value.length)
                text = 'At least ' + wrong.minLength + ' characters';
            else if (wrong.validity.patternMismatch) text = 'Six digits';
            problem(form, (label ? label + ': ' : '') + text);
            wrong.focus();
        },
        true
    );
    document.querySelectorAll('form').forEach(function (form) {
        form.noValidate = true;
    });

    /** The button is busy until the work is done */
    async function busy(button, work) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        try {
            return await work();
        } finally {
            button.disabled = false;
            button.removeAttribute('aria-busy');
        }
    }

    /** Posts a form to the server; throws with the words of the server when it refuses */
    async function send(url, fields) {
        var response;
        try {
            response = await fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
                body: new URLSearchParams(fields),
            });
        } catch (cause) {
            throw new Error('Posterrama does not answer. Check whether it is running.', { cause });
        }
        var data = await response.json().catch(function () {
            return null;
        });
        if (!response.ok || !data) {
            var error = new Error(
                (data && data.error) || 'It did not work (' + response.status + ')'
            );
            error.status = response.status;
            throw error;
        }
        return data;
    }

    document.querySelectorAll('[data-shows]').forEach(function (button) {
        var input = document.getElementById(button.dataset.shows);
        button.addEventListener('click', function () {
            var hidden = input.type === 'password';
            input.type = hidden ? 'text' : 'password';
            button.textContent = hidden ? 'Hide' : 'Show';
            button.setAttribute('aria-pressed', String(hidden));
            input.focus();
        });
    });

    window.entry = { problem: problem, busy: busy, send: send };
    wall();
})();
