# Flake Census

Flake Census runs a repeatable test matrix against an owned receipt-processing fixture. Two disclosed faults seed missing and duplicate receipts in selected samples. Every batch saves its case IDs, sample numbers and outcomes. Flake Census selects the case with the most recorded failures for replay. The Omega analyst explains that choice, and a second agent writes a morning report grounded in the same totals. Each saved agent report includes the computed replay ID alongside the two drafts.

## Run the prototype checks

Install dependencies with `npm ci`, then run `npm test`. Use Node 22.18 or newer.

Run `node src/shift.mjs --smoke`. It completes three short batches without contacting the model provider. To observe the live agent handoff, add `--live-agents` with a free, zero-credit-limit OpenRouter key in the environment. The script uses only the pinned Nvidia free model.

A full run uses `node src/shift.mjs`. It runs 14 batches, one every 30 minutes, and saves agent reports after batches 1, 7 and 14. It fails at completion if an agent phase failed. The runner appends timestamped events to `shift.ndjson` alongside the batch records and prints the same events to stdout.

The runner writes to `runs/smoke` or `runs/night` under the current working directory. To start an independent run, use a separate working directory and invoke the same script by its absolute path. Each run directory is single-writer. After a hard stop, rerun the same command with the same flags. The worker acquires a SQLite writer lock, resumes from the saved plan and committed batches, and logs a separate resume event. Keep the lock database in the run directory while a worker uses it. A report interrupted during inference is flagged in the final status. The process leaves a durable record so it does not replay a request whose outcome is unknown.

Tirion drafted the initial census, shift checkpoints, restart lock, and run directory validation during the event. Codex reviewed and repaired the code, integrated the Omega workflow, and added regression tests. Claude Code reviewed the implementation and event requirements.
