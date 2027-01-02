/**
 * Runs inside the container image that has a browser: node - < check-browser.js
 * The maker of Living Posters draws in a browser that nobody sees, without a graphics card and as an
 * ordinary user. So that is what has to work: it starts, draws in 3D with fine colours, and gives a picture.
 */
const { spawnSync } = require('child_process');

const page = `<body><script>
try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
    if (!gl.getExtension('EXT_color_buffer_float')) throw 'no fine colours';
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 64, 64);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
    gl.clearColor(3, 0.5, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel = new Float32Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
    if (pixel[0] !== 3) throw 'another colour: ' + pixel;
    if (!canvas.toDataURL('image/jpeg').startsWith('data:image/jpeg')) throw 'no picture';
    document.body.textContent = 'It ' + 'draws';
} catch (error) {
    document.body.textContent = 'Wrong: ' + error;
}
</script>`;

const { stdout, stderr, status, error } = spawnSync(
    'chromium',
    [
        '--headless=new',
        // A container does not let a browser make a room of its own inside it
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--enable-unsafe-swiftshader',
        '--dump-dom',
        `data:text/html,${encodeURIComponent(page)}`,
    ],
    { encoding: 'utf8', timeout: 60000 }
);
if (!stdout?.includes('It draws')) {
    console.error(error?.message || '', `status ${status}`, stdout, String(stderr).slice(-2000));
    process.exit(1);
}
