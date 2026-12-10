// A parser for the tests of the warm-up: each parse gives the count of the texts it parsed before,
// so zero is a parse on a cold grammar.
let parsed = 0;
exports.parse = () => parsed++;
