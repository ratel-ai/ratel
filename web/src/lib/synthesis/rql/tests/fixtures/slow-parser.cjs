// A parser for the tests of the parse bound: "wait" never returns, "fail" throws, any other text
// gives its length. "method" gives a value with a method, as a lexer token has. "die" ends its
// worker with no answer.
//
// With signals (`threadSignals` of test-support.ts) as its options: "wait" says that a thread is in
// the parser. "hold" waits for the gate, gives its answer, then says that the answer is sent.
// "quit" answers, waits for the gate, then its worker exits.
const ENTERED = 0;
const GATE = 1;
const SENT = 2;

exports.parse = (text, signals) => {
  if (text === "wait") {
    if (signals) Atomics.add(signals, ENTERED, 1);
    for (;;) {}
  }
  if (text === "fail") throw new Error("no parse\nsecond line");
  if (text === "die") process.exit(1);
  if (text === "hold") {
    Atomics.wait(signals, GATE, 0);
    setImmediate(() => {
      Atomics.store(signals, SENT, 1);
      Atomics.notify(signals, SENT);
    });
  }
  if (text === "quit") {
    setImmediate(() => {
      Atomics.wait(signals, GATE, 0);
      process.exit(0);
    });
  }
  if (text === "method") return [{ value: "a", toString: () => "a" }];
  return text.length;
};
