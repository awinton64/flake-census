# Flake Census

Flake Census runs a repeatable test matrix against an owned receipt-processing fixture. Two disclosed faults seed missing and duplicate receipts in selected samples. Every batch saves its case IDs, sample numbers and outcomes. The Omega analyst recommends a replay based on those counts. A second Omega agent writes a morning report grounded in the same totals. The persisted test records are the source of truth.

## Run the prototype checks

Install dependencies with `npm ci`, then run `npm test`. Use Node 22.18 or newer.

Run `node src/shift.mjs runs/smoke --smoke` after creating the `runs` directory. It completes three short batches without contacting the model provider. To observe the live agent handoff, add `--live-agents` with a free, zero-credit-limit OpenRouter key in the environment. The script uses only the pinned Nvidia free model.

A full run uses `node src/shift.mjs runs/night` in a new run directory. It runs 14 batches, one every 30 minutes, and saves agent reports after batches 1, 7 and 14. It fails at completion if an agent phase failed. Preserve stdout as JSON Lines alongside the batch records.

Each directory is single-writer. For a controlled restart demonstration after a hard stop, first establish the recorded writer PID has exited. Remove its stale `worker.lock` and restart with `--resume` and the same flags. A resumed run retains its original schedule and logs a separate start event. A report interrupted during inference is flagged in the final status. The process leaves a durable record so it does not replay a request whose outcome is unknown.

Tirion generated the initial census implementation during the event. Codex reviewed and repaired the implementation and integrated the Omega workflow.
