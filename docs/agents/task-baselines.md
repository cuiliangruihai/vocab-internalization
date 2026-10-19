# Task baselines

Use a task baseline when you need to preserve the current working tree and rerun a command against that exact code later. The tool copies tracked and untracked project files, so it also preserves edits that are not committed.

## Capture and replay

Run these commands from the repository root:

```sh
python -m scripts.task_baseline snapshot --name practice-submit
python -m scripts.task_baseline verify work/task-snapshots/<snapshot-name>
python -m scripts.task_baseline run work/task-snapshots/<snapshot-name> -- npm test
```

The same commands are available through `npm run task:baseline -- <subcommand>`.

For the final complete web check, use `npm run verify:web:frozen`. It captures and rechecks the source tree, then runs `npm run verify:web` from a temporary copy. The copied source stays fixed even while the shared checkout changes. UI data, traces, screenshots, and the HTML report remain under `work/ui-qa/frozen-runs/<snapshot-name>/`; the command log and exit status remain under the snapshot's `runs/` directory. Build output and temporary dependencies stay in the disposable copy.

The snapshot is written under `work/task-snapshots/` with a UTC timestamp. `snapshot --dry-run` prints the file, directory, dependency, and runtime inventory without creating files. `run` verifies the snapshot before execution, copies it to a temporary workspace, verifies file hashes while copying, and runs the supplied argument vector there. It initializes a local Git index in that temporary copy so checks using `git ls-files` see the captured source. The temporary repository has no commit history. The saved source stays unchanged. The command output and exit status are saved under the snapshot's `runs/` directory.

Use the repository's `python -m pytest -q`, `npm test`, or `npm run verify:web` command after `--`. Shell operators need an explicit shell, for example:

```sh
python -m scripts.task_baseline run work/task-snapshots/<snapshot-name> -- sh -c 'npm ci && npm run verify:web'
```

That form installs Node packages inside the temporary workspace. Without an install command, the runner can reuse the original `node_modules` only when the snapshot's `package.json` and `package-lock.json` hashes still match. It never copies `node_modules` into the saved snapshot.

## What the snapshot records

`task-baseline.json` lists every copied file with its SHA-256 hash, size, and permission bits; every copied directory; each excluded path and reason; every detected dependency directory and whether it was copied; the Git commit; and the Python and Node versions. The source tree includes `tools/`, `data/`, hidden project files, and untracked source files. The inventory detects missing, extra, or changed files and directories before `verify` or `run` proceeds.

The snapshot omits Git internals, `work/`, dependency installs and virtual environments, build and test output, caches, `.env` files other than safe examples, `.envrc`, `.npmrc`, `.pypirc`, `.netrc`, credential files, private keys and certificates, PDFs, logs, and SQLite databases with their WAL/SHM/journal files. Local agent memory is also excluded. The exact exclusions and dependency paths appear in the manifest.

Capture and replay use the same Python major/minor version. Replay also requires the Node major version recorded at capture and the minimum from `.nvmrc` or `package.json`. If replay reports a runtime mismatch, activate the recorded toolchain and run `verify` again. A captured `node_modules` directory is reused only after the lockfile hashes match; if it is absent or stale, install packages in the temporary workspace as shown above.

## Completion check

A baseline is ready for review when `verify` reports success and the saved manifest lists the expected source files, dependency directories, and runtime versions. A replay is complete when the command has exited and its `runs/<id>/run.json` records the exit code and `output.log` contains the command output.
