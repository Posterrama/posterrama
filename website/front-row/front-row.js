// The clips only play while they can be seen, and not at all for who does not want movement.
const films = [...document.querySelectorAll('video')];
const button = document.querySelector('.still');
let isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const seen = new Set();

function play() {
    for (const film of films) {
        if (!isStill && seen.has(film)) film.play().catch(() => {});
        else film.pause();
    }
    button.textContent = isStill ? 'Play the clips' : 'Stop the clips';
    button.setAttribute('aria-pressed', String(isStill));
}
const watch = new window.IntersectionObserver(
    all => {
        for (const { target, isIntersecting } of all)
            if (isIntersecting) seen.add(target);
            else seen.delete(target);
        play();
    },
    { rootMargin: '10% 0px' }
);
for (const film of films) watch.observe(film);
button.addEventListener('click', () => {
    isStill = !isStill;
    play();
});
play();
