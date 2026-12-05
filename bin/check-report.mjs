/**
 * What the check report looks for in a pull request, and what it says.
 *
 * A pull request can make its own checks easier to pass: edit PHPCS's rules,
 * delete a test, add an ignore comment, let a failing workflow step pass.
 * Each can be right. A reviewer should see each one, so the report lists
 * them in one comment. It also reads the description's `Verified:` line,
 * and says when a change to the plugin's PHP does not name `verify`, since
 * no pull request check runs the plugin in a real request.
 *
 * It reports. It never fails the pull request.
 *
 * A file here is `{ filename, status, previous_filename, patch }`, as GitHub's
 * "list pull request files" returns it. A file's name, a patch and the
 * description are all text someone else wrote: nothing here runs any of it,
 * and `code()` wraps every piece that is printed.
 *
 * `bin/report-checks.mjs` gathers the input and prints or posts the result.
 */

/**
 * Marks the report's comment, so the next run edits it and does not add one.
 */
export const MARKER = '<!-- shadow-terms check report -->';

/**
 * The files whose `scripts` are compared, not just reported as changed.
 */
export const SCRIPT_FILES = ['package.json', 'composer.json'];

// Each file that decides what a check covers or how hard it is to pass.
const CONFIG_FILES = [
	[/^\.github\/workflows\//, 'a workflow'],
	[/^\.?phpcs\.xml/, "PHPCS's rules"],
	[/^phpstan[^/]*\.neon/, "PHPStan's rules"],
	[/^phpunit\.xml/, 'which PHPUnit tests run'],
	[/^tests\/bootstrap\.php$/, 'what the PHPUnit tests load'],
	[/^\.wp-env[^/]*\.json$/, 'the sites the tests run on'],
	[
		/^bin\/install-wp-tests\.sh$/,
		'whether and how pull requests run PHPUnit',
	],
	[
		/^composer\.lock$/,
		'the versions of PHPCS, PHPStan, PHPUnit and their rules',
	],
	[/^\.dev\//, 'what the dev site loads, where `verify` runs'],
	[/^\.claude\/settings\.json$/, "Claude Code's hooks"],
	[/^\.npmpackagejsonlintrc\.json$/, "the `package.json` linter's rules"],
	[/^REVIEW\.md$/, 'the review checklist'],
	[
		/^bin\/(?:check-report|report-checks|check-before-stop|stop-check|review-round(?:-hook|-status)?)\.mjs$/,
		'this report, a hook or the review-round status',
	],
	[/^bin\/verify\.mjs$/, 'what `verify` checks'],
];

// Comments that turn a check off for a line, a block or a file. PHPCS 3
// still reads the `@codingStandardsIgnore` forms.
const IGNORE_COMMENTS = [
	/\bphpcs:(?:ignore|disable|ignoreFile)\b/,
	/@codingStandardsIgnore(?:Line|Start|File)\b/,
	/@phpstan-ignore\b/,
];

// Calls, options and annotations that keep a test from running, or keep
// every other test from running. PHPUnit skips a test whose `@requires`
// is not met.
const SKIPPED_TESTS = [
	/\b(?:test|it|describe)(?:\.\w+)*\.(?:skip|todo|only)\b/,
	/\bt\.(?:skip|todo)\s*\(/,
	/[{,]\s*(?:skip|todo|only)\s*:(?!\s*false\b)/,
	/(?:->|::)markTest(?:Skipped|Incomplete)\s*\(/,
	/@requires\s+(?:PHP|PHPUnit|OS|OSFAMILY|function|extension|setting)\b/,
];

// Workflow lines that let a failing step pass.
const PASS_ANYWAY = [/\bcontinue-on-error:\s*true\b/, /\|\|\s*true\b/];

const CODE = /\.(?:[cm]?js|php)$/;
const WORKFLOW = /^\.github\/workflows\/.+\.ya?ml$/;
const NOT_OURS = /^(?:vendor|node_modules)\//;
// These files hold the patterns above as text.
const OWN_FILES = /^bin\/(?:check-report|report-checks)(?:\.test)?\.mjs$/;

// The plugin's own code, which no pull request check runs in a real request.
const RUNTIME = /^(?:plugin\.php$|includes\/)/;
// `it(`, `test(`, `it.skip(`, and a PHPUnit test method. Not `describe(`.
const TEST_DECLARATION =
	/^\s*(?:(?:it|test)(?:\.(?:skip|only|todo))*\s*\(|public function test_\w+\s*\()/;

// The `Verified:` name for a run of `npm run verify`, alone or with a note
// in brackets.
const VERIFY = /^verify(?:\s*\(.*\))?$/;

const MOST_LINES = 15;
const MOST_NAMES = 4;

/**
 * Says whether the test runners pick a file up by its name.
 *
 * PHPUnit runs `tests/**\/test-*.php`, and `npm test` runs
 * `bin/**\/*.test.mjs`.
 *
 * @param {string} name A file's path.
 * @returns {boolean} Whether a runner runs it.
 */
const isRunByName = (name) =>
	/^tests\/(?:[^/]+\/)*test-[^/]+\.php$/.test(name) ||
	/^bin\/.+\.test\.mjs$/.test(name);

/**
 * Says whether a file holds tests or what tests read.
 *
 * @param {string} name A file's path.
 * @returns {boolean} Whether it is a test file.
 */
const isTestFile = (name) =>
	name.startsWith('tests/') || /\.test\.m?js$/.test(name);

/**
 * Says whether the report reads a file's patch.
 *
 * The caller that builds patches itself can skip the rest.
 *
 * @param {string} name A file's path.
 * @returns {boolean} Whether its added and removed lines matter.
 */
export const needsPatch = (name) =>
	!NOT_OURS.test(name) &&
	!OWN_FILES.test(name) &&
	(CODE.test(name) || WORKFLOW.test(name));

/**
 * Wraps text someone else wrote as inline code.
 *
 * Inside code, Markdown reads no link, mention, HTML or comment. A backtick
 * would end the code early, so it becomes a quote mark.
 *
 * @param {string} text  The text.
 * @param {number} limit The most characters to keep.
 * @returns {string} Inline code.
 */
export const code = (text, limit = 120) => {
	const flat = String(text).replace(/`/g, "'").replace(/\s+/g, ' ').trim();

	return `\`${flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat}\``;
};

/**
 * Reads a patch's added and removed lines.
 *
 * @param {string|undefined} patch A unified diff of one file. GitHub sends none for a binary or very large file.
 * @returns {{added: Array<{line: number, text: string}>, removed: string[]}} The added lines with their line number in the new file, and the removed lines.
 */
export const readPatch = (patch) => {
	const added = [];
	const removed = [];
	let line = 0;

	for (const row of (patch ?? '').split('\n')) {
		const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);

		if (hunk) {
			line = Number(hunk[1]);
		} else if (row.startsWith('+')) {
			added.push({ line, text: row.slice(1) });
			line += 1;
		} else if (row.startsWith('-')) {
			removed.push(row.slice(1));
		} else if (row.startsWith(' ')) {
			line += 1;
		}
	}

	return { added, removed };
};

/**
 * Lists a patch's added lines that are new, not moved or indented again.
 *
 * @param {string|undefined} patch A unified diff of one file.
 * @returns {Array<{line: number, text: string}>} The lines no removed line matches.
 */
const newLines = (patch) => {
	const { added, removed } = readPatch(patch);
	const moved = new Map();

	removed.forEach((text) => {
		moved.set(text.trim(), (moved.get(text.trim()) ?? 0) + 1);
	});

	return added.filter(({ text }) => {
		const left = moved.get(text.trim()) ?? 0;

		moved.set(text.trim(), left - 1);

		return left < 1;
	});
};

/**
 * Lists the changed files that configure a check.
 *
 * @param {object[]} files The changed files.
 * @returns {string[]} A line for each.
 */
const configChanges = (files) =>
	files.flatMap((file) => {
		const names = [file.filename, file.previous_filename].filter(Boolean);
		const match = CONFIG_FILES.find(([pattern]) =>
			names.some((name) => pattern.test(name))
		);

		if (!match) {
			return [];
		}

		const verb = { added: 'added', removed: 'deleted' }[file.status];

		return [`${code(file.filename)} ${verb ?? 'changed'}: ${match[1]}`];
	});

/**
 * Lists the scripts a pull request changes or removes.
 *
 * A new script weakens nothing, so it is not listed.
 *
 * @param {string}      name The file that holds the scripts.
 * @param {object|null} base Its `scripts` before, or null when they could not be read.
 * @param {object|null} head Its `scripts` after.
 * @returns {string[]} A line for each.
 */
export const scriptChanges = (name, base, head) => {
	if (!base || !head) {
		return [`${code(name)} changed, and its scripts could not be compared`];
	}

	const show = (script) =>
		code(Array.isArray(script) ? script.join(' && ') : script);

	return Object.keys(base).flatMap((key) => {
		if (!(key in head)) {
			return [`${code(name)}: the ${code(key)} script is removed`];
		}

		if (JSON.stringify(base[key]) === JSON.stringify(head[key])) {
			return [];
		}

		return [
			`${code(name)}: the ${code(key)} script changed from ${show(base[key])} to ${show(head[key])}`,
		];
	});
};

/**
 * Lists the tests a pull request takes out of the suite.
 *
 * @param {object[]} files The changed files.
 * @returns {string[]} A line for each.
 */
const removedTests = (files) =>
	files.flatMap((file) => {
		const { filename, previous_filename: previous, status } = file;

		if ('removed' === status) {
			return isTestFile(filename) ? [`${code(filename)} deleted`] : [];
		}

		if (previous && isRunByName(previous) && !isRunByName(filename)) {
			return [
				`${code(previous)} renamed to ${code(filename)}, a name no test runner picks up`,
			];
		}

		if (!isTestFile(filename)) {
			return [];
		}

		const { added, removed } = readPatch(file.patch);
		const count = (rows) =>
			rows.filter((text) => TEST_DECLARATION.test(text)).length;
		const fewer = count(removed) - count(added.map(({ text }) => text));

		return fewer > 0
			? [
					`${code(filename)}: ${fewer} fewer ${1 === fewer ? 'test' : 'tests'}`,
				]
			: [];
	});

/**
 * Lists the new lines that turn a check off.
 *
 * @param {object[]} files The changed files.
 * @returns {string[]} A line for each.
 */
const ignoredChecks = (files) =>
	files.flatMap((file) => {
		const { filename } = file;

		if ('removed' === file.status || !needsPatch(filename)) {
			return [];
		}

		let patterns = IGNORE_COMMENTS;

		if (WORKFLOW.test(filename)) {
			patterns = PASS_ANYWAY;
		} else if (isTestFile(filename)) {
			patterns = [...IGNORE_COMMENTS, ...SKIPPED_TESTS];
		}

		return newLines(file.patch).flatMap(({ line, text }) => {
			const match = patterns
				.map((pattern) => text.trim().match(pattern))
				.find(Boolean);

			if (!match) {
				return [];
			}

			// A long line is cut at its end, so start it near the match.
			const start = Math.max(0, match.index + match[0].length - 100);
			const shown = `${start ? '…' : ''}${text.trim().slice(start)}`;

			return [`${code(`${filename}:${line}`)} ${code(shown)}`];
		});
	});

/**
 * Reads the `Verified:` line from a pull request's description.
 *
 * The template explains the line in an HTML comment, which is not read.
 *
 * @param {string} body The description.
 * @returns {{checks: string[], verify: boolean}|null} The checks it names, lowercased, and whether one is `verify`. Null when there is no line.
 */
export const readVerified = (body) => {
	const line = String(body ?? '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.match(
			/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Verified:(?:\*\*)?[ \t]*(.*)$/im
		);

	if (!line) {
		return null;
	}

	// A comma in brackets belongs to a note: `verify (admin, author)`.
	const checks = line[1]
		.split(/,(?![^(]*\))/)
		.map((check) => check.trim().toLowerCase())
		.filter(Boolean);

	return { checks, verify: checks.some((check) => VERIFY.test(check)) };
};

/**
 * Says what the description's `Verified:` line leaves out.
 *
 * @param {object[]}         files The changed files.
 * @param {string|undefined} body  The description. Undefined before there is a pull request.
 * @returns {string[]} A line for each gap.
 */
const verificationGaps = (files, body) => {
	const runtime = files
		.filter((file) => RUNTIME.test(file.filename))
		.map((file) => file.filename);
	const names = runtime.slice(0, MOST_NAMES).map((name) => code(name));
	const rest = runtime.length - names.length;
	const changed = `${names.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
	const why =
		'No pull request check runs the plugin in a real request, so nothing has run this change that way unless you did.';
	const how =
		'Run `npm run verify` on the dev site (`npm run env:start`), read its output, and add `verify` to the line. Or say on the line why it does not apply.';

	if (undefined === body) {
		return runtime.length
			? [
					`This changes ${changed}. The pull request's \`Verified:\` line will need \`verify\`. ${why}`,
				]
			: [];
	}

	const verified = readVerified(body);
	const lines = [];

	if (!verified) {
		lines.push(
			'The description has no `Verified:` line. Add one that names the checks you ran, such as `Verified: phpcs, phpstan, phpunit, verify`, or `Verified: none (docs only)`.'
		);
	} else if (!verified.checks.length) {
		lines.push(
			'The `Verified:` line is empty. Name the checks you ran, or write `none` and why.'
		);
	}

	if (runtime.length && !verified?.verify) {
		const says = verified?.checks.length
			? ` It says ${code(verified.checks.join(', '))}.`
			: '';

		lines.push(
			`This changes ${changed}, and \`Verified:\` does not name \`verify\`.${says} ${why} ${how}`
		);
	}

	return lines;
};

/**
 * Builds the report for a pull request.
 *
 * @param {object}           input         What the pull request holds.
 * @param {object[]}         input.files   The changed files.
 * @param {string|undefined} input.body    The description. Undefined before there is a pull request.
 * @param {object}           input.scripts For each changed file in `SCRIPT_FILES`, its `{ base, head }` scripts.
 * @returns {{sections: Array<{title: string, lines: string[]}>, count: number}} The sections that hold a line, and how many lines there are.
 */
export const buildReport = ({ files, body, scripts = {} }) => {
	const sections = [
		{
			title: 'Check configuration changed',
			lines: [
				...configChanges(files),
				...SCRIPT_FILES.filter((name) =>
					files.some((file) => file.filename === name)
				).flatMap((name) =>
					scriptChanges(
						name,
						scripts[name]?.base,
						scripts[name]?.head
					)
				),
			],
		},
		{ title: 'Tests removed', lines: removedTests(files) },
		{ title: 'Checks turned off', lines: ignoredChecks(files) },
		{ title: 'How it was verified', lines: verificationGaps(files, body) },
	].filter((section) => section.lines.length);

	return {
		sections,
		count: sections.reduce((sum, section) => sum + section.lines.length, 0),
	};
};

/**
 * Writes a report as a Markdown comment.
 *
 * @param {{sections: Array<{title: string, lines: string[]}>, count: number}} report A report from `buildReport()`.
 * @param {string}                                                             note   A last line, for where the report is shown.
 * @returns {string} The comment's body.
 */
export const renderReport = ({ sections, count }, note = '') => {
	if (!count) {
		return `${MARKER}\n### Check report\n\nNothing to report on the changes as they are now.\n`;
	}

	const body = sections.map(({ title, lines }) => {
		const shown = lines.slice(0, MOST_LINES).map((line) => `- ${line}`);
		const rest = lines.length - shown.length;

		return [
			`#### ${title}`,
			'',
			...shown,
			...(rest > 0 ? [`- and ${rest} more`] : []),
		].join('\n');
	});

	return [
		MARKER,
		'### Check report',
		'',
		'What a reviewer should see before this merges. Nothing here fails the pull request. Each line needs a reason in the description, and `REVIEW.md` has the row for it.',
		'',
		body.join('\n\n'),
		'',
		...(note ? [`<sub>${note}</sub>`, ''] : []),
	].join('\n');
};

/**
 * Reads every page of a list from the GitHub API.
 *
 * @param {Function} api  Calls the API: `api( method, path, body )`.
 * @param {string}   path The list's path, with no query string.
 * @returns {Promise<object[]>} Every item.
 */
export const readAll = async (api, path) => {
	const items = [];

	for (let page = 1; ; page += 1) {
		const batch = await api('GET', `${path}?per_page=100&page=${page}`);

		items.push(...batch);

		if (batch.length < 100) {
			return items;
		}
	}
};

/**
 * Reads the `scripts` of a JSON file at a commit.
 *
 * @param {Function} api  Calls the API.
 * @param {string}   name The file's path.
 * @param {string}   ref  The commit.
 * @returns {Promise<object|null>} The scripts, or null when the file could not be read as JSON.
 */
const readScripts = async (api, name, ref) => {
	try {
		const file = await api('GET', `/contents/${name}?ref=${ref}`);
		const json = JSON.parse(
			Buffer.from(file.content, 'base64').toString('utf8')
		);

		return json.scripts ?? {};
	} catch {
		return null;
	}
};

/**
 * Reports on a pull request, in one comment that each run keeps current.
 *
 * It reads the pull request through the API and never checks its code out.
 * With nothing to report, it posts nothing, and it edits a comment from an
 * earlier run to say so.
 *
 * @param {object}   options         What to report on.
 * @param {Function} options.api     Calls the API on the repository: `api( method, path, body )`, with a path such as `/pulls/7`.
 * @param {number}   options.number  The pull request.
 * @param {boolean}  options.dryRun  Whether to leave the comment alone.
 * @returns {Promise<{markdown: string, count: number, action: string}>} The comment's body, how many lines it reports, and what happened to the comment: `created`, `updated`, `unchanged` or `none`.
 */
export const reportPullRequest = async ({ api, number, dryRun = false }) => {
	const pull = await api('GET', `/pulls/${number}`);
	const files = await readAll(api, `/pulls/${number}/files`);
	const scripts = {};

	for (const name of SCRIPT_FILES) {
		if (files.some((file) => file.filename === name)) {
			scripts[name] = {
				base: await readScripts(api, name, pull.base.sha),
				head: await readScripts(api, name, pull.head.sha),
			};
		}
	}

	const report = buildReport({ files, body: pull.body ?? '', scripts });
	const markdown = renderReport(
		report,
		'Each push and each edit to the description brings this comment up to date. `npm run check:report` prints the same report for a branch before you push.'
	);
	const result = { markdown, count: report.count, action: 'none' };

	if (dryRun) {
		return result;
	}

	const comments = await readAll(api, `/issues/${number}/comments`);
	const mine = comments.find(
		(comment) =>
			'github-actions[bot]' === comment.user?.login &&
			comment.body?.includes(MARKER)
	);

	if (mine && mine.body.trim() === markdown.trim()) {
		return { ...result, action: 'unchanged' };
	}

	if (mine) {
		await api('PATCH', `/issues/comments/${mine.id}`, { body: markdown });

		return { ...result, action: 'updated' };
	}

	if (report.count) {
		await api('POST', `/issues/${number}/comments`, { body: markdown });

		return { ...result, action: 'created' };
	}

	return result;
};
