/** Made of parts, so that no scanner reads a sample as a leaked key. */
export const fake = (...parts: string[]) => parts.join("");
export const A = (n: number, ch = "a") => ch.repeat(n);

/** A sample, or a sample and the part of it that is the value. */
export type Sample = string | readonly [text: string, value: string];

/** What each rule of `VENDOR_KEY_RULES` must find, and what it must leave. Invented values. */
export const VENDOR_KEY_SAMPLES: Record<string, { pos: Sample[]; neg: string[] }> = {
  PASSWORD_PHRASE: {
    pos: [
      ["The password is hunter2!", "hunter2!"],
      ["la contraseña es Tr0ub4dor&3. Gracias", "Tr0ub4dor&3"],
      ['password is "S3cret-Value"', "S3cret-Value"],
    ],
    neg: ["The password is incorrect", "password is required.", "the password is 12 characters"],
  },
  AWS_ACCESS_KEY_ID: { pos: [fake("AKIA", "IOSFODNN7EXAMPLE")], neg: ["AKIA123"] },
  AWS_SECRET_ACCESS_KEY: {
    pos: [fake("wJalrXUtnFEMI/K7MDENG/", "bPxRfiCYEXAMPLEKEY")],
    neg: [A(40)],
  },
  GCP_API_KEY: { pos: [fake("AIza", A(35, "B"))], neg: [fake("AIza", A(10, "B"))] },
  GCP_OAUTH: { pos: [fake("GOCSPX-", A(28)), fake("ya29.", A(40))], neg: ["GOCSPX-short"] },
  PAYMENTS_KEY: {
    pos: [
      fake("sk_", "live_", A(24, "4")),
      fake("rk_", "test_", A(24, "x")),
      fake("whsec_", A(32)),
    ],
    neg: [fake("pk_", "live_", A(24))],
  },
  OPENAI: {
    pos: [fake("sk-", "proj-", A(48)), fake("sk-", A(20, "A"), "T3BlbkFJ", A(20, "B"))],
    neg: ["sk-short"],
  },
  ANTHROPIC: { pos: [fake("sk-", "ant-", "api03-", A(93))], neg: ["sk-ant-x"] },
  GITHUB: { pos: [fake("ghp_", A(36)), fake("github_pat_", A(82))], neg: ["ghp_short"] },
  GITLAB: { pos: [fake("glpat-", A(20))], neg: ["glpat-x"] },
  SLACK: {
    pos: [
      fake("xoxb-", "123456789012-", "1234567890123-", A(24)),
      fake("https://hooks.slack.com/services/", "T00000000/B00000000/", A(24, "X")),
    ],
    neg: ["xoxb-1"],
  },
  SENDGRID: { pos: [fake("SG.", A(22), ".", A(43))], neg: ["SG.x.y"] },
  TWILIO: { pos: [fake("SK", A(32, "0"))], neg: ["SK123"] },
  NPM: { pos: [fake("npm_", A(36))], neg: ["npm_x"] },
  PYPI: { pos: [fake("pypi-", "AgEIcHlwaS5vcmc", A(60))], neg: ["pypi-x"] },
  HUGGINGFACE: { pos: [fake("hf_", A(34))], neg: ["hf_x"] },
  AI_PROVIDERS: {
    pos: [
      fake("gsk_", A(52)),
      fake("pplx-", A(48)),
      fake("sk-", "or-v1-", A(64, "a")),
      fake("sk-lf-", "00000000-0000-0000-0000-000000000000"),
    ],
    neg: ["gsk_x", "fc-123"],
  },
  SAAS: {
    pos: [
      fake("lin_api_", A(40)),
      fake("dapi", A(32, "a")),
      fake("PMAK-", A(24, "a"), "-", A(34, "b")),
      fake("rtl_", A(32)),
    ],
    neg: ["secret_x", "rtl_x"],
  },
  MORE_PREFIXES: {
    pos: [
      fake("glsa_", A(32), "_", A(8, "f")),
      fake("pul-", A(40, "a")),
      fake("HRKU-AA", A(58)),
      fake("xapp-", "1-A0B1C2-123-", A(20)),
    ],
    neg: ["glsa_x", "pul-123"],
  },
  TELEGRAM_BOT: { pos: [fake("123456789:", "AA", A(33))], neg: ["123456789:AAx"] },
  JWT: {
    pos: [fake("eyJ", "hbGciOiJIUzI1NiJ9", ".eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0", ".", A(43))],
    neg: ["eyJhbGciOiJIUzI1NiJ9"],
  },
  BEARER: {
    pos: [[fake("Bearer ", A(20, "z"), "0123456789"), fake(A(20, "z"), "0123456789")]],
    neg: ["Bearer token", "Token verification_in_progress_now"],
  },
  PRIVATE_KEY: {
    pos: [
      fake(
        "-----BEGIN RSA ",
        "PRIVATE KEY-----\n",
        A(64, "M"),
        "\n-----END RSA ",
        "PRIVATE KEY-----",
      ),
    ],
    neg: ["-----BEGIN PUBLIC KEY-----"],
  },
  URL_CREDENTIALS: {
    pos: [[fake("postgres://app:", "s3cr3tPass", "@db.internal:5432"), "s3cr3tPass"]],
    neg: ["https://example.com/a:b@c"],
  },
  ASSIGNMENT: {
    pos: [
      [fake("api_key=", "9f8a7b6c5d4e3f2a1b0c"), "9f8a7b6c5d4e3f2a1b0c"],
      [fake('password": "', "Tr0ub4dor&3xx", '"'), "Tr0ub4dor&3xx"],
      [fake('\\"access_token\\":\\"', "abcDEF123456", '\\"'), "abcDEF123456"],
      [fake("password: '", "correct horse battery", "'"), "correct horse battery"],
      // A value that only starts like a mask is still a value.
      [fake("password=", "[A]hunter2hunter2"), "[A]hunter2hunter2"],
      [fake('password": "', "[X]Tr0ub4dor3", '"'), "[X]Tr0ub4dor3"],
    ],
    neg: [
      "token count: 12",
      "password=[SECRET]",
      "password=[EMAIL_3c374c43] next",
      'password": "[SECRET]"',
      "password: '[SECRET]'",
      "password: required",
      "max_tokens: 4096",
      "token_count=128000",
      "The password policy requires 12 characters.",
    ],
  },
};
