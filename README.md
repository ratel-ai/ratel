# Screenshots of the plan "Agent-first evals over MCP"

Images for the description of the ratel pull request from `plan/agent-first-evals-over-mcp`. This branch holds only these images and this file. It is not merged.

| File | What it shows |
|---|---|
| `01-live-list-traces.png` | `list_traces` in the list view, live: Otto's 4 traces |
| `02-live-replay-run-summary.png` | `get_run_summary` in the replay view, live |
| `03-live-detail-sandbox-version.png` | `sandbox_get_version` in the detail view: a pushed version, failed, both secrets missing |
| `04-live-detail-dataset.png` | `evals_get_dataset` in the detail view: `otto-poster-briefs` |
| `05-live-detail-eval.png` | `evals_get` in the detail view: eval `otto-posters`, 6 scorers, 4 cases |
| `07-live-eval-run.png` | `evals_get_run` in the eval-run view: run 2, completed, 75% |
| `08-live-eval-compare.png` | `evals_compare` in the eval-compare view: run 2 against the pinned baseline, unchanged |
| `09-live-score-history.png` | `evals_get_history` in the series view: the score per run, baseline marked |
| `10-new-sandbox-dialog.png` | New sandbox dialog: the prompt for a coding agent, then step 1 `ratel init` |
| `11-new-sandbox-frameworks.png` | New sandbox dialog: step 2, the adapters and a sample per framework |
| `12-new-sandbox-push.png` | New sandbox dialog: `ratel.yaml`, the Dockerfile and step 4 `ratel push` |

01 to 09 were drawn by the MCP Apps reference host with live results of the local server (2026-12-03). 10 to 12 were taken on the merged plan branch, open-source edition (2026-12-04).
