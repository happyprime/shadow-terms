/**
 * What the Stop hook decides once the checks for the changed files have run.
 *
 * `bin/check-before-stop.mjs` runs the checks when a Claude Code turn ends
 * with changed code. A failure goes back to Claude, which then tries again.
 * AGENTS.md says to stop and ask a person after three failed attempts, so
 * the third failure in a row ends the turn and tells the person.
 *
 * The hook runs what is cheap and says something for what changed: PHPCS on
 * changed PHP, PHPStan when PHP it analyses changed, `npm test` when a file
 * under `bin/` or a file its tests read changed, and `npm run lint:package`
 * when `package.json` or its linter's rules changed. PHPUnit needs a
 * WordPress site in Docker, so it is left to the pull request and to
 * AGENTS.md.
 */

/**
 * The paths the checks read, as git pathspecs. `*.php` matches at any depth.
 */
export const WATCHED = [
	'*.php',
	'bin',
	'package.json',
	'.npmpackagejsonlintrc.json',
	'readme.txt',
	'.wp-env.floor.json',
	'phpcs.xml.dist',
	'phpstan.neon.dist',
	'composer.json',
	'composer.lock',
];

/**
 * Files outside `bin/` that change what `npm test` runs or reads.
 * `bin/floor.test.mjs` reads the last three.
 */
export const RUN_ALL_JS = [
	'package.json',
	'plugin.php',
	'readme.txt',
	'.wp-env.floor.json',
];

// What `npm run lint:package` reads.
const LINTED_PACKAGE = ['package.json', '.npmpackagejsonlintrc.json'];

/**
 * Files that change what every PHP check does.
 */
export const RUN_ALL_PHP = [
	'phpcs.xml.dist',
	'phpstan.neon.dist',
	'composer.json',
	'composer.lock',
];

// What `npm test` runs, and what its tests import. `RUN_ALL_JS` names the
// rest of what they read.
const TESTED = /^bin\//;
// What `phpcs.xml.dist` and its ruleset leave out.
const NOT_STYLED = /(?:^|\/)(?:vendor|node_modules)\/|\.asset\.php$/;
// What `phpstan.neon.dist` analyses.
const ANALYSED = /^(?:plugin\.php$|includes\/|tests\/)/;

const ALL_PHP = [
	['composer', 'phpcs'],
	['composer', 'phpstan'],
];

const PHP = /\.php$/;

/**
 * Decides which checks the changed files need.
 *
 * PHPCS runs on the changed PHP it styles, and PHPStan once, on everything,
 * when any PHP it analyses changed: a change to one function can break a
 * caller. A deleted PHP file runs both in full, since PHPCS has no file to
 * read and a caller may still need the file. A change under `bin/` or to a
 * file in `RUN_ALL_JS` runs `npm test`, and a change to `package.json` or its
 * linter's rules runs `lint:package`. Pull requests still run everything,
 * PHPUnit included.
 *
 * @param {Array<{path: string, deleted: boolean}>} changes The changed files, relative to the repository.
 * @returns {Array<string[]>} Each command as its arguments, such as `['npm', 'test']`.
 */
export const plan = (changes) => {
	const paths = changes.map(({ path }) => path).sort();
	const any = (names) => paths.some((path) => names.includes(path));
	const styled = changes.filter(
		({ path }) => PHP.test(path) && !NOT_STYLED.test(path)
	);
	const analysed = changes.filter(
		({ path }) => PHP.test(path) && ANALYSED.test(path)
	);
	const commands = [];

	if (any(RUN_ALL_JS) || paths.some((path) => TESTED.test(path))) {
		commands.push(['npm', 'test']);
	}

	if (any(LINTED_PACKAGE)) {
		commands.push(['npm', 'run', 'lint:package']);
	}

	if (
		[...styled, ...analysed].some(({ deleted }) => deleted) ||
		any(RUN_ALL_PHP)
	) {
		commands.push(...ALL_PHP);
	} else {
		if (styled.length) {
			commands.push([
				'composer',
				'phpcs',
				'--',
				...styled.map(({ path }) => path).sort(),
			]);
		}

		if (analysed.length) {
			commands.push(['composer', 'phpstan']);
		}
	}

	return commands;
};

/**
 * Says what a command needs installed, and how to install it.
 *
 * PHPCS and PHPStan are Composer's dev tools. A `composer install --no-dev`
 * leaves `vendor/` without them, so `vendor/` alone does not say they are
 * there. `npm test` needs Node alone, which runs this hook.
 *
 * @param {string[]} command A command from `plan()`.
 * @returns {{file: string, install: string}|null} A file that must exist, relative to the repository, and the command that installs it. Null when nothing needs installing.
 */
export const needs = (command) => {
	if ('composer' === command[0]) {
		return {
			file: `vendor/bin/${'phpstan' === command[1] ? 'phpstan' : 'phpcs'}`,
			install: 'composer install',
		};
	}

	if (command.includes('lint:package')) {
		return {
			file: 'node_modules/.bin/npmPkgJsonLint',
			install: 'npm ci',
		};
	}

	return null;
};

/**
 * How many failures in a row end the turn.
 */
export const ATTEMPTS = 3;

const MOST_OUTPUT = 6000;

/**
 * Keeps the end of a command's output, where the errors and the totals are.
 *
 * PHPCS prints colour codes whatever `NO_COLOR` says, because the ruleset
 * turns colours on. Claude reads them as noise, so they are removed.
 *
 * @param {string} output What the command printed.
 * @returns {string} At most the last `MOST_OUTPUT` characters, from the start of a line.
 */
export const clip = (output) => {
	const text = String(output)
		.replace(/\u001b\[[\d;]*m/g, '')
		.trim();

	if (text.length <= MOST_OUTPUT) {
		return text;
	}

	const end = text.slice(-MOST_OUTPUT);

	return `[…]\n${end.slice(end.indexOf('\n') + 1)}`;
};

/**
 * Decides what the hook does with the checks' result.
 *
 * `active` is Claude Code's `stop_hook_active`: true when this turn is still
 * running only because a Stop hook sent it back. A count that cannot be read
 * then is taken as the last attempt, so a state file that cannot be written
 * ends the turn and never loops.
 *
 * @param {object}      result             What happened.
 * @param {boolean}     result.passed      Whether every check passed.
 * @param {boolean}     result.active      Whether a Stop hook already sent this turn back.
 * @param {string}      result.session     The session's ID.
 * @param {string}      result.fingerprint What identifies the files as they are now.
 * @param {object|null} result.state       What the last run stored, if anything.
 * @returns {{action: string, attempt: number, state: object}} `pass`, `block` or `release`, which failed attempt this is, and what to store.
 */
export const decide = ({ passed, active, session, fingerprint, state }) => {
	if (passed) {
		return {
			action: 'pass',
			attempt: 0,
			state: { session, passed: fingerprint, failures: 0 },
		};
	}

	const before =
		state?.session === session && Number.isInteger(state.failures)
			? state.failures
			: ATTEMPTS - 1;
	const attempt = active ? before + 1 : 1;

	return {
		action: attempt < ATTEMPTS ? 'block' : 'release',
		attempt,
		state: { session, passed: state?.passed ?? null, failures: attempt },
	};
};

/**
 * Lists the failed commands with the end of what each printed.
 *
 * @param {Array<{command: string, output: string}>} failed The commands that failed.
 * @returns {string} Their names and output.
 */
const describe = (failed) =>
	failed
		.map(({ command, output }) => `$ ${command}\n${clip(output)}`)
		.join('\n\n');

/**
 * Writes what Claude reads when the hook sends a turn back.
 *
 * @param {Array<{command: string, output: string}>} failed  The commands that failed.
 * @param {number}                                   attempt Which failed attempt this is.
 * @returns {string} The reason the turn cannot end yet.
 */
export const blockReason = (failed, attempt) =>
	[
		`${failed.map(({ command }) => `\`${command}\``).join(' and ')} failed. Fix the cause before you finish.`,
		'Do not turn a rule off, skip a test or edit a check\'s configuration to get it to pass. AGENTS.md, "When a check fails", says why.',
		`This is failed attempt ${attempt} of ${ATTEMPTS}. After the third, the turn ends and the person is told.`,
		'',
		describe(failed),
	].join('\n');

/**
 * Writes what the person reads when the hook lets a failing turn end.
 *
 * @param {Array<{command: string, output: string}>} failed The commands that failed.
 * @returns {string} A message for the person.
 */
export const releaseMessage = (failed) =>
	`${failed.map(({ command }) => `\`${command}\``).join(' and ')} still failed after ${ATTEMPTS} attempts, so the turn has ended without a fix. AGENTS.md says to stop and ask a person at this point. Run the command to see the failure.`;
