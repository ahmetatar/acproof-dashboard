/**
 * Light or dark as chosen on the page, set before the first paint; without a choice, as the system is. A cookie, since it
 * is one for every port: each project's dashboard has its own.
 */
const theme = /(?:^|; )acproof-theme=(light|dark)(?:;|$)/.exec(document.cookie)?.[1];
if (theme) document.documentElement.dataset.theme = theme;
