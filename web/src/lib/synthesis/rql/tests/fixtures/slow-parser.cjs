// A parser for the tests of the parse bound: "wait" never returns, "fail" throws, any other text
// gives its length. "method" gives a value with a method, as a lexer token has. "quit" answers, then
// its worker exits. "die" ends its worker with no answer.
exports.parse = (text) => {
  if (text === "wait") for (;;) {}
  if (text === "fail") throw new Error("no parse\nsecond line");
  if (text === "die") process.exit(1);
  if (text === "quit") setTimeout(() => process.exit(0), 5);
  if (text === "method") return [{ value: "a", toString: () => "a" }];
  return text.length;
};
