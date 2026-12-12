// A parser for the tests of the worker start: it loads only once the test opens the gate, as a
// large grammar loads late on a slow CPU. Its options are the signals (`threadSignals` of
// test-support.ts) and the time that its start takes by the clock of its thread: the fixture sets
// that clock. Each parse then gives the length of the text at once.
const { workerData } = require("node:worker_threads");

const ENTERED = 0;
const GATE = 1;
const SENT = 2;
const { signals, startMs } = workerData.options;

Atomics.add(signals, ENTERED, 1);
Atomics.wait(signals, GATE, 0);
performance.now = () => workerData.startedAtEpochMs + startMs - performance.timeOrigin;
// The worker says it is ready in this turn of its event loop: the signal comes after.
setImmediate(() => {
  Atomics.store(signals, SENT, 1);
  Atomics.notify(signals, SENT);
});
exports.parse = (text) => text.length;
