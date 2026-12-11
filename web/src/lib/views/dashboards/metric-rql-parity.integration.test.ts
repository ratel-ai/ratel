import { before, mock } from "node:test";
import { metricRqlParitySuite, POSTGRES_PARITY_ENGINE } from "./metric-rql-parity-suite";

/** The parity matrix of the form and RQL, with RQL on Postgres (`metric-rql-parity-suite.ts`). */
metricRqlParitySuite(POSTGRES_PARITY_ENGINE);

// The executor stops a run on `Date`, 2 seconds for an alert rule: a held machine passes no time here.
before(() => mock.timers.enable({ apis: ["Date"] }));
