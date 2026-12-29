/** The website has the icon of the app at the place where services look without reading the page */
const fs = require('fs');
const path = require('path');

test('website/favicon.ico is the icon of the app', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '../..', file));
    expect(read('website/favicon.ico').equals(read('public/favicon.ico'))).toBe(true);
});
