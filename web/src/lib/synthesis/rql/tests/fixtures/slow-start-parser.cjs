// A parser for the tests of the worker start: it takes 600 ms to load, as a large grammar does on
// a slow CPU. Each parse then gives the length of the text at once.
const until = Date.now() + 600;
while (Date.now() < until) {}
exports.parse = (text) => text.length;
