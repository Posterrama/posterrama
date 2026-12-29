/** Fills the page with the address of this computer. */
const at = id => document.getElementById(id);

window.posterrama.address().then(({ address, others, picture }) => {
    document.body.dataset.found = String(!!address);
    if (!address) return;
    at('qr').src = picture;
    at('address').textContent = address.replace(/^http:\/\//, '');
    if (others) {
        at('others').textContent = `Does it not open? Try ${others
            .split(' ')
            .map(one => one.replace(/^http:\/\//, ''))
            .join(' or ')}`;
    }
});

at('copy').addEventListener('click', async () => {
    await window.posterrama.copy();
    at('copy').textContent = 'Copied';
    setTimeout(() => (at('copy').textContent = 'Copy the address'), 2000);
});
