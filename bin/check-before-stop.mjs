/**
 * Runs the cheap checks for what changed when a Claude Code turn ends: PHPCS
 * and PHPStan for PHP, `npm test` for `bin/` and what its tests read, and
 * `npm run lint:package` for `package.json` and its linter's rules.
 *
 * `.claude/settings.json` runs this as a Stop hook. It reads the hook's JSON
 * from standard input and answers with JSON on standard output:
 *
 * - Nothing, when the checks pass or there is nothing to check. The turn ends.
 * - `{ "decision": "block", "reason": … }` when a check fails. Claude reads
 *   the reason and keeps working.
 * - `{ "systemMessage": … }` on the third failure in a row. The turn ends and
 *   the person reads the message.
 *
 * It checks only when a watched file differs from `origin/trunk`, and only
 * when those files have changed since they last passed. The last result is
 * kept in the git directory, which in a worktree is not `./.git`. `plan()` in
 * `stop-check.mjs` says which checks run. A check whose tool is not installed
 * is skipped, and the person is told how to install it, once for each state
 * of the files.
 *
 * It always exits 0. A hook that exits with an error does not hold the turn,
 * and one that cannot run must not hold it either.
 *
 * Try it: `echo '{}' | node bin/check-before-stop.mjs`
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	WATCHED,
	blockReason,
	decide,
	needs,
	plan,
	releaseMessage,
} from './stop-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * Runs git in the repository.
 *
 * @param {...string} command The arguments.
 * @returns {string} What it printed.
 */
const git = (...command) =>
	execFileSync('git', command, {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'ignore'],
	});

/**
 * Reads JSON, or nothing when it cannot be read.
 *
 * @param {Function} read Returns the JSON text.
 * @returns {object|null} The value.
 */
const json = (read) => {
	try {
		return JSON.parse(read());
	} catch {
		return null;
	}
};

/**
 * Runs a command and gathers what it prints.
 *
 * @param {string[]} argv The command and its arguments.
 * @returns {Promise<{command: string, passed: boolean, output: string}>} Whether it exited 0, and its output.
 */
const run = ([file, ...args]) =>
	new Promise((resolve) => {
		const command = [file, ...args].join(' ');
		let output = '';
		// Arguments are file names, so no shell reads them. Windows finds
		// `npm` and `composer` only through one.
		const child = spawn(file, args, {
			cwd: root,
			shell: 'win32' === process.platform,
			// Colour codes are noise in what Claude reads.
			env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
		});

		child.stdout.on('data', (chunk) => (output += chunk));
		child.stderr.on('data', (chunk) => (output += chunk));
		child.on('error', (error) =>
			resolve({ command, passed: false, output: error.message })
		);
		child.on('close', (status) =>
			resolve({ command, passed: 0 === status, output })
		);
	});

/**
 * Answers the hook.
 *
 * @param {object} output What Claude Code reads from standard output.
 */
const answer = (output) => {
	process.stdout.write(`${JSON.stringify(output)}\n`);
};

try {
	const input = json(() => readFileSync(0, 'utf8')) ?? {};

	// With no `origin/trunk` to compare with, every watched file counts.
	let base = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

	try {
		base = git('merge-base', 'HEAD', 'origin/trunk').trim();
	} catch {
		// Git's empty tree, above.
	}

	const changes = git('diff', base, '--', ...WATCHED);
	// Without renames, a moved file reads as deleted and added, so its new
	// name is checked.
	const changed = git(
		'diff',
		'--name-only',
		'--no-renames',
		'-z',
		base,
		'--',
		...WATCHED
	)
		.split('\0')
		.filter(Boolean);
	const untracked = git(
		'ls-files',
		'--others',
		'--exclude-standard',
		'-z',
		'--',
		...WATCHED
	)
		.split('\0')
		.filter(Boolean);

	if (changes || untracked.length) {
		const hash = createHash('sha1').update(changes);

		untracked.forEach((name) =>
			hash.update(name).update(readFileSync(`${root}${name}`))
		);

		const fingerprint = hash.digest('hex');
		// Relative to the repository in a plain checkout, absolute in a worktree.
		const stateFile = resolvePath(
			root,
			git(
				'rev-parse',
				'--git-path',
				'shadow-terms-stop-check.json'
			).trim()
		);
		const state = json(() => readFileSync(stateFile, 'utf8'));

		if (state?.passed !== fingerprint) {
			const planned = plan(
				[...new Set([...changed, ...untracked])].map((path) => ({
					path,
					deleted: !existsSync(`${root}${path}`),
				}))
			);
			const missing = planned.filter((command) => {
				const need = needs(command);

				return need && !existsSync(`${root}${need.file}`);
			});
			const commands = planned.filter(
				(command) => !missing.includes(command)
			);
			const results = await Promise.all(commands.map(run));
			const failed = results.filter((result) => !result.passed);
			const skipped = missing.length
				? `Not run, because a tool is missing: ${missing
						.map(
							(command) =>
								`\`${command.join(' ')}\` (run \`${needs(command).install}\`)`
						)
						.join(', ')}.`
				: '';
			const decision = decide({
				passed: !failed.length,
				active: true === input.stop_hook_active,
				session: String(input.session_id ?? ''),
				fingerprint,
				state,
			});

			// A check whose tool is missing is reported once for these files,
			// not at the end of every turn: what did run passed, and is stored
			// as passed. The next change to a watched file checks again.
			try {
				writeFileSync(stateFile, JSON.stringify(decision.state));
			} catch {
				// `decide()` ends the turn next time when nothing was stored.
			}

			if ('block' === decision.action) {
				answer({
					decision: 'block',
					reason: [blockReason(failed, decision.attempt), skipped]
						.filter(Boolean)
						.join('\n\n'),
				});
			} else if ('release' === decision.action) {
				answer({
					systemMessage: [releaseMessage(failed), skipped]
						.filter(Boolean)
						.join(' '),
				});
			} else if (skipped) {
				answer({ systemMessage: skipped });
			}
		}
	}
} catch (error) {
	answer({
		systemMessage: `The checks hook could not run: ${error.message}`,
	});
}
