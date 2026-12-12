/**
 * Make each write to stdout end before the next statement. `run.mjs` loads this in each process.
 *
 * Node sends the report of a test process through stdout, and by default a part of it can wait in
 * memory. Then `--test-force-exit` drops the end of the report, and a logger that writes to the file
 * descriptor damages the report.
 */
process.stdout._handle?.setBlocking?.(true);
