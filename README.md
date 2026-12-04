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
| `10-new-sandbox-choice.png` | New sandbox with `githubRepositories` on: `Push your image` or `Connect a GitHub repository` |
| `11-new-sandbox-agent.png` | New sandbox, `Push your image`, on Agent: the prompt for a coding agent |
| `12-new-sandbox-human.png` | New sandbox on Human: step 2, the framework tabs on one line with a scroll fade |
| `13-sandboxes-list-wide.png` | The Sandboxes list at 1600 px: the table uses the full width, the section text keeps its reading width |
| `14-github-wizard-repository.png` | The GitHub wizard after `Connect GitHub` with the local fake GitHub (`GITHUB_APP_FAKE=1`): the demo repository |

01 to 09 were drawn by the MCP Apps reference host with live results of the local server (2026-12-03). 10 to 14 were taken on the plan branch, open-source edition, with `FF_GITHUB_REPOSITORIES` and the local fake GitHub (2026-12-04).
