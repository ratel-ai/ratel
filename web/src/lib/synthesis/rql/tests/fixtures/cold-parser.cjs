// A parser for the tests of the warm-up: its first parse in a worker takes 400 ms, as a cold
// grammar does on a loaded machine; each later parse gives the length of the text at once.
let cold = true;
exports.parse = (text) => {
  if (cold) {
    cold = false;
    const until = Date.now() + 400;
    while (Date.now() < until) {}
  }
  return text.length;
};
