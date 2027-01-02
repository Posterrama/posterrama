/* The Living Posters move while they are seen, and hang still for who asked for less movement */

const still = window.matchMedia('(prefers-reduced-motion: reduce)');
const clips = document.querySelectorAll('.moving video');
const seen = new Set();
const play = clip => {
    if (seen.has(clip) && !still.matches) clip.play().catch(() => {});
    else clip.pause();
};
const watch = new IntersectionObserver(
    entries => {
        for (const { target, isIntersecting } of entries) {
            seen[isIntersecting ? 'add' : 'delete'](target);
            play(target);
        }
    },
    { threshold: 0.2 }
);
for (const clip of clips) watch.observe(clip);
still.addEventListener('change', () => clips.forEach(play));
