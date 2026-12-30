'use strict';
// Compatibility entry added locally: this WorkBuddy build ships only the lite-wb bundle
// (codebuddy-lite-wb.mjs). Full/headless entry requests are forwarded to that bundle so
// `bin/codebuddy -p ...` and `CODEBUDDY_FORCE_HEADLESS_BUNDLE=1` can start a real process.
const { pathToFileURL } = require('url');
const { join } = require('path');

import(pathToFileURL(join(__dirname, 'codebuddy-lite-wb.mjs')).href).catch((error) => {
    console.error(error);
    process.exit(1);
});
