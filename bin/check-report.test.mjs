import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MARKER,
	buildReport,
	code,
	needsPatch,
	readPatch,
	readVerified,
	renderReport,
	reportPullRequest,
	scriptChanges,
} from './check-report.mjs';

/**
 * Builds a one-hunk patch.
 *
 * @param {number}   start The first line's number in the new file.
 * @param {string[]} rows  Lines that start with `+`, `-` or a space.
 * @returns {string} A unified diff.
 */
const patch = (start, rows) =>
	`@@ -${start},9 +${start},9 @@\n${rows.join('\n')}`;

/**
 * Builds a modified file.
 *
 * @param {string}   filename The file's path.
 * @param {string[]} rows     Its patch's lines, from line 10.
 * @returns {object} A file as GitHub lists it.
 */
const modified = (filename, rows = []) => ({
	filename,
	status: 'modified',
	patch: patch(10, rows),
});

/**
 * Lists a report's lines under one title.
 *
 * @param {object} input What `buildReport()` takes.
 * @param {string} title A section's title.
 * @returns {string[]} The section's lines, or none when it is absent.
 */
const section = (input, title) =>
	buildReport(input).sections.find((found) => found.title === title)?.lines ??
	[];

/**
 * Fails unless the text holds the part.
 *
 * @param {string} text The text.
 * @param {string} part What it must hold.
 */
const contains = (text, part) =>
	assert.ok(
		text.includes(part),
		`${JSON.stringify(text)} does not contain ${JSON.stringify(part)}`
	);

const VERIFIED = 'Verified: phpcs, phpstan, phpunit, verify';

describe('readPatch', () => {
	it('numbers added lines as they are in the new file', () => {
		const { added, removed } = readPatch(
			[
				'@@ -4,3 +4,4 @@ function a() {',
				' kept',
				'-old',
				'+new',
				'+newer',
				' kept',
				'@@ -40,2 +41,3 @@',
				' kept',
				'+last',
				'\\ No newline at end of file',
			].join('\n')
		);

		assert.deepEqual(added, [
			{ line: 5, text: 'new' },
			{ line: 6, text: 'newer' },
			{ line: 42, text: 'last' },
		]);
		assert.deepEqual(removed, ['old']);
	});

	it('reads nothing from a file GitHub sends no patch for', () => {
		assert.deepEqual(readPatch(undefined), { added: [], removed: [] });
	});
});

describe('code', () => {
	it('keeps what someone else wrote inside the code span', () => {
		assert.equal(
			code('`@someone` <!-- x --> [a](b)\n# h'),
			"`'@someone' <!-- x --> [a](b) # h`"
		);
	});

	it('cuts a long line', () => {
		assert.equal(code('x'.repeat(200)).length, 122);
	});
});

describe('check configuration', () => {
	const title = 'Check configuration changed';

	for (const filename of [
		'.github/workflows/php-checks.yml',
		'phpcs.xml.dist',
		'.phpcs.xml',
		'phpstan.neon.dist',
		'phpstan-baseline.neon',
		'phpunit.xml.dist',
		'tests/bootstrap.php',
		'.wp-env.json',
		'.wp-env.tests.json',
		'.wp-env.floor.json',
		'.dev/seed.php',
		'.dev/mu-plugins/shadow-terms-demo.php',
		'.claude/settings.json',
		'.npmpackagejsonlintrc.json',
		'REVIEW.md',
		'bin/check-report.mjs',
		'bin/report-checks.mjs',
		'bin/check-before-stop.mjs',
		'bin/stop-check.mjs',
		'bin/review-round.mjs',
		'bin/review-round-hook.mjs',
		'bin/review-round-status.mjs',
		'bin/verify.mjs',
		'composer.lock',
		'bin/install-wp-tests.sh',
	]) {
		it(`lists a change to ${filename}`, () => {
			const lines = section(
				{ files: [modified(filename)], body: VERIFIED },
				title
			);

			assert.equal(lines.length, 1);
			contains(lines[0], `\`${filename}\` changed`);
		});
	}

	it('lists a config file that is deleted or renamed away', () => {
		const lines = section(
			{
				files: [
					{ filename: 'phpcs.xml.dist', status: 'removed' },
					{
						filename: 'old-rules.neon',
						previous_filename: 'phpstan.neon.dist',
						status: 'renamed',
					},
				],
				body: VERIFIED,
			},
			title
		);

		assert.deepEqual(lines, [
			"`phpcs.xml.dist` deleted: PHPCS's rules",
			"`old-rules.neon` changed: PHPStan's rules",
		]);
	});

	it('says what the lock file and the PHPUnit setup decide', () => {
		const lines = section(
			{
				files: [
					modified('composer.lock'),
					{ filename: 'bin/install-wp-tests.sh', status: 'removed' },
				],
				body: VERIFIED,
			},
			title
		);

		assert.deepEqual(lines, [
			'`composer.lock` changed: the versions of PHPCS, PHPStan, PHPUnit and their rules',
			'`bin/install-wp-tests.sh` deleted: whether and how pull requests run PHPUnit',
		]);
	});

	it('leaves other files alone', () => {
		const files = [
			modified('README.md'),
			modified('readme.txt'),
			modified('includes/api.php'),
			modified('bin/other-script.sh'),
			modified('.github/dependabot.yml'),
		];

		assert.equal(buildReport({ files, body: VERIFIED }).count, 0);
	});

	it('compares the scripts of package.json', () => {
		const lines = section(
			{
				files: [modified('package.json')],
				body: VERIFIED,
				scripts: {
					'package.json': {
						base: {
							test: 'node --test "bin/**/*.test.mjs"',
							'lint:package': 'npmPkgJsonLint .',
						},
						head: {
							test: 'node --test bin/stop-check.test.mjs',
							verify: 'node bin/verify.mjs',
						},
					},
				},
			},
			title
		);

		assert.deepEqual(lines, [
			'`package.json`: the `test` script changed from `node --test "bin/**/*.test.mjs"` to `node --test bin/stop-check.test.mjs`',
			'`package.json`: the `lint:package` script is removed',
		]);
	});

	it('says nothing of a package.json whose scripts are as they were', () => {
		const scripts = { test: 'node --test' };
		const input = {
			files: [modified('package.json')],
			body: VERIFIED,
			scripts: {
				'package.json': { base: scripts, head: { ...scripts } },
			},
		};

		assert.equal(buildReport(input).count, 0);
	});

	it('joins a Composer script that is a list', () => {
		assert.deepEqual(
			scriptChanges(
				'composer.json',
				{ phpunit: ['vendor/bin/phpunit', '@phpunit:multisite'] },
				{ phpunit: ['vendor/bin/phpunit'] }
			),
			[
				'`composer.json`: the `phpunit` script changed from `vendor/bin/phpunit && @phpunit:multisite` to `vendor/bin/phpunit`',
			]
		);
	});

	it('says so when the scripts could not be read', () => {
		assert.deepEqual(scriptChanges('package.json', null, {}), [
			'`package.json` changed, and its scripts could not be compared',
		]);
	});
});

describe('tests removed', () => {
	const title = 'Tests removed';

	it('lists a deleted test and fixture', () => {
		const files = [
			{ filename: 'tests/test-term-sync.php', status: 'removed' },
			{ filename: 'bin/stop-check.test.mjs', status: 'removed' },
			{ filename: 'tests/fixtures/a.json', status: 'removed' },
			{ filename: 'includes/sync.php', status: 'removed' },
		];

		assert.deepEqual(section({ files, body: VERIFIED }, title), [
			'`tests/test-term-sync.php` deleted',
			'`bin/stop-check.test.mjs` deleted',
			'`tests/fixtures/a.json` deleted',
		]);
	});

	it('lists a test renamed to a name no runner picks up', () => {
		const files = [
			{
				filename: 'tests/TermSync.php',
				previous_filename: 'tests/test-term-sync.php',
				status: 'renamed',
			},
			{
				filename: 'tests/stop-check.test.mjs',
				previous_filename: 'bin/stop-check.test.mjs',
				status: 'renamed',
			},
			{
				filename: 'tests/test-sync.php',
				previous_filename: 'tests/test-term-sync.php',
				status: 'renamed',
			},
			{
				filename: 'tests/multisite/test-sync.php',
				previous_filename: 'tests/test-sync.php',
				status: 'renamed',
			},
		];

		assert.deepEqual(section({ files, body: VERIFIED }, title), [
			'`tests/test-term-sync.php` renamed to `tests/TermSync.php`, a name no test runner picks up',
			'`bin/stop-check.test.mjs` renamed to `tests/stop-check.test.mjs`, a name no test runner picks up',
		]);
	});

	it('counts the tests a file loses', () => {
		const files = [
			modified('tests/test-term-sync.php', [
				'-	public function test_a(): void {',
				'-	public function test_b(): void {',
				'+	public function test_a_and_b(): void {',
			]),
			modified('bin/stop-check.test.mjs', [
				"-	it('reads a', () => {",
				"-	test('reads b', () => {",
			]),
		];

		assert.deepEqual(section({ files, body: VERIFIED }, title), [
			'`tests/test-term-sync.php`: 1 fewer test',
			'`bin/stop-check.test.mjs`: 2 fewer tests',
		]);
	});

	it('says nothing of a renamed test, or a removed describe', () => {
		const files = [
			modified('bin/stop-check.test.mjs', [
				"-	it('opens', () => {",
				"+	it('opens the panel', () => {",
				"-	describe('panel', () => {",
			]),
		];

		assert.equal(buildReport({ files, body: VERIFIED }).count, 0);
	});
});

describe('checks turned off', () => {
	const title = 'Checks turned off';

	for (const [filename, text] of [
		[
			'includes/api.php',
			'// phpcs:ignore WordPress.Security.NonceVerification',
		],
		['includes/api.php', '// phpcs:disable'],
		['plugin.php', '// phpcs:ignoreFile'],
		['includes/api.php', '// @phpstan-ignore-next-line'],
		['includes/api.php', '/** @phpstan-ignore argument.type */'],
		['.dev/seed.php', '// phpcs:ignore'],
		['tests/test-api.php', "$this->markTestSkipped( 'Later.' );"],
		['tests/test-api.php', "$this->markTestIncomplete( 'Later.' );"],
		['tests/test-api.php', "self::markTestSkipped( 'Later.' );"],
		['tests/test-api.php', "static::markTestIncomplete( 'Later.' );"],
		['tests/test-api.php', "parent::markTestSkipped( 'Later.' );"],
		['tests/test-api.php', '* @requires PHP >= 8.0'],
		['tests/test-api.php', '* @requires PHPUnit 10'],
		['tests/test-api.php', '/** @requires extension mysqli */'],
		['tests/test-api.php', '* @requires function imagecreate'],
		['tests/test-api.php', '* @requires OS Linux'],
		['tests/test-api.php', '* @requires setting memory_limit 2G'],
		['includes/api.php', '// @codingStandardsIgnoreLine'],
		['includes/api.php', '// @codingStandardsIgnoreStart'],
		['plugin.php', '// @codingStandardsIgnoreFile'],
		['bin/a.test.mjs', "it.skip('reads', () => {"],
		['bin/a.test.mjs', "describe.skip('plan', () => {"],
		['bin/a.test.mjs', "it.only('reads', () => {"],
		['bin/a.test.mjs', "it.todo('reads');"],
		['bin/a.test.mjs', "test('reads', { skip: true }, () => {"],
		[
			'bin/a.test.mjs',
			"it('reads', { timeout: 9, todo: 'later' }, () => {",
		],
		['bin/a.test.mjs', "t.skip('later');"],
		['.github/workflows/php-checks.yml', '        continue-on-error: true'],
		['.github/workflows/check-report.yml', '        run: npm test || true'],
	]) {
		it(`lists a new line in ${filename}: ${text}`, () => {
			const files = [modified(filename, [' kept', `+\t${text}`])];

			assert.deepEqual(section({ files, body: VERIFIED }, title), [
				`\`${filename}:11\` ${code(text)}`,
			]);
		});
	}

	it('shows the end of a long line, where the match is', () => {
		const text = `run: ${'x'.repeat(300)} || true`;
		const files = [
			modified('.github/workflows/php-checks.yml', [`+${text}`]),
		];
		const [line] = section({ files, body: VERIFIED }, title);

		assert.match(
			line,
			/^`\.github\/workflows\/php-checks\.yml:10` `…x+ \|\| true`$/
		);
	});

	it('says nothing of a line that only moved or was indented again', () => {
		const files = [
			modified('includes/api.php', [
				'-	// phpcs:ignore WordPress.Security.NonceVerification',
				'+		// phpcs:ignore WordPress.Security.NonceVerification',
			]),
		];

		assert.equal(buildReport({ files, body: VERIFIED }).count, 0);
	});

	it('lists the second of two alike lines when only one moved', () => {
		const files = [
			modified('includes/api.php', [
				'-// phpcs:ignore',
				'+// phpcs:ignore',
				' kept',
				'+// phpcs:ignore',
			]),
		];

		assert.deepEqual(section({ files, body: VERIFIED }, title), [
			'`includes/api.php:12` `// phpcs:ignore`',
		]);
	});

	it('does not read prose, vendor code or its own patterns', () => {
		const rows = [
			'+// phpcs:ignore',
			"+it.only('x')",
			"+self::markTestSkipped( 'x' );",
			'+ * @requires PHP 8.0',
			'+// @codingStandardsIgnoreLine',
		];
		const files = [
			modified('AGENTS.md', rows),
			modified('vendor/a/b.php', rows),
			modified('bin/check-report.test.mjs', rows),
			{
				filename: 'includes/a.php',
				status: 'removed',
				patch: patch(1, rows),
			},
		];

		assert.deepEqual(section({ files, body: VERIFIED }, title), []);
	});

	it('reads a skip only in a test, and a turned-on rule nowhere', () => {
		const files = [
			modified('includes/api.php', [
				'+test.skip( item );',
				"+$this->markTestSkipped( 'Not a test file.' );",
				"+self::markTestSkipped( 'Not a test file.' );",
				'+ * @requires PHP 8.0',
				'+$args = { skip: true };',
				'+// phpcs:enable',
				'+// @codingStandardsIgnoreEnd',
				'+$this->skipWithoutMultisite();',
			]),
			modified('bin/a.test.mjs', [
				"+test('reads', { skip: false }, () => {",
				'+ * @requires node:fs',
			]),
		];

		assert.equal(buildReport({ files, body: VERIFIED }).count, 0);
	});
});

describe('readVerified', () => {
	it('reads the checks a line names', () => {
		assert.deepEqual(readVerified(`## Testing\n\n${VERIFIED}\n`), {
			checks: ['phpcs', 'phpstan', 'phpunit', 'verify'],
			verify: true,
		});
	});

	for (const [line, checks, verify] of [
		['- Verified: PHPUnit, Verify', ['phpunit', 'verify'], true],
		['**Verified:** verify', ['verify'], true],
		[
			'Verified: verify (admin, author), phpcs',
			['verify (admin, author)', 'phpcs'],
			true,
		],
		['Verified: none (docs only)', ['none (docs only)'], false],
		['Verified: none (docs, comments)', ['none (docs, comments)'], false],
		['Verified: phpunit, verify-ish', ['phpunit', 'verify-ish'], false],
		['Verified: verify:all', ['verify:all'], false],
		[
			'Verified: phpunit:multisite, phpunit:floor, node',
			['phpunit:multisite', 'phpunit:floor', 'node'],
			false,
		],
		['Verified:', [], false],
	]) {
		it(`reads ${line}`, () => {
			assert.deepEqual(readVerified(line), { checks, verify });
		});
	}

	it('does not read the line the template shows in a comment', () => {
		assert.deepEqual(
			readVerified('<!--\nVerified: phpcs, verify\n-->\nVerified: phpcs'),
			{ checks: ['phpcs'], verify: false }
		);
		assert.equal(readVerified('<!-- Verified: phpcs -->'), null);
	});

	it('reads none from a description without the line', () => {
		assert.equal(readVerified('I verified: it works.'), null);
		assert.equal(readVerified(null), null);
	});
});

describe('how it was verified', () => {
	const title = 'How it was verified';
	const runtime = modified('includes/api.php');

	it('asks for the line when there is none', () => {
		const [line] = section(
			{ files: [modified('README.md')], body: '' },
			title
		);

		contains(line, 'has no `Verified:` line');
	});

	it('asks for checks when the line is empty', () => {
		const lines = section({ files: [runtime], body: 'Verified:' }, title);

		assert.equal(lines.length, 2);
		contains(lines[0], 'line is empty');
	});

	it('names the plugin files when the line has no verify', () => {
		const files = [
			modified('plugin.php'),
			runtime,
			modified('includes/sync.php'),
			modified('includes/taxonomy.php'),
			modified('includes/class-terms-controller.php'),
		];
		const lines = section(
			{ files, body: 'Verified: phpcs, phpstan' },
			title
		);

		assert.equal(lines.length, 1);
		contains(
			lines[0],
			'This changes `plugin.php`, `includes/api.php`, `includes/sync.php`, `includes/taxonomy.php` and 1 more, and `Verified:` does not name `verify`. It says `phpcs, phpstan`.'
		);
	});

	it('tells how to run it', () => {
		const [line] = section(
			{ files: [runtime], body: 'Verified: phpunit' },
			title
		);

		contains(
			line,
			'Run `npm run verify` on the dev site (`npm run env:start`), read its output, and add `verify` to the line.'
		);
	});

	it('is content with verify on the line', () => {
		assert.equal(
			buildReport({ files: [runtime], body: VERIFIED }).count,
			0
		);
		assert.equal(
			buildReport({
				files: [runtime],
				body: 'Verified: verify (admin, author)',
			}).count,
			0
		);
	});

	it('asks for it when a plugin file was deleted', () => {
		const files = [{ filename: 'includes/old.php', status: 'removed' }];
		const lines = section({ files, body: 'Verified: phpunit' }, title);

		assert.equal(lines.length, 1);
		contains(lines[0], 'This changes `includes/old.php`');
	});

	it('asks for no verify when no plugin file changed', () => {
		const files = [
			modified('tests/test-term-sync.php'),
			modified('.dev/seed.php'),
			modified('bin/stop-check.mjs'),
			modified('readme.txt'),
		];

		assert.deepEqual(
			section({ files, body: 'Verified: phpunit, node' }, title),
			[]
		);
	});

	it('reminds a branch with no description yet, only for a plugin file', () => {
		const lines = section({ files: [runtime], body: undefined }, title);

		assert.equal(lines.length, 1);
		contains(
			lines[0],
			"The pull request's `Verified:` line will need `verify`."
		);
		assert.equal(
			buildReport({ files: [modified('README.md')], body: undefined })
				.count,
			0
		);
	});
});

describe('renderReport', () => {
	it('says there is nothing to report', () => {
		const markdown = renderReport(
			buildReport({ files: [], body: VERIFIED })
		);

		assert.ok(markdown.startsWith(MARKER));
		contains(markdown, 'Nothing to report');
	});

	it('titles each section and cuts a long one', () => {
		const files = Array.from({ length: 20 }, (_, index) => ({
			filename: `tests/test-${index}.php`,
			status: 'removed',
		}));
		const markdown = renderReport(
			buildReport({ files, body: VERIFIED }),
			'A note.'
		);

		assert.ok(markdown.startsWith(`${MARKER}\n### Check report\n`));
		contains(
			markdown,
			'#### Tests removed\n\n- `tests/test-0.php` deleted'
		);
		contains(markdown, '- `tests/test-14.php` deleted\n- and 5 more');
		assert.ok(!markdown.includes('test-15.php'));
		assert.ok(markdown.trimEnd().endsWith('<sub>A note.</sub>'));
	});

	it('prints what someone else wrote only as code', () => {
		const files = [
			{ filename: 'tests/test-`@someone`<!--.php', status: 'removed' },
			modified('includes/a.php', [
				'+// phpcs:ignore -- ` @someone <img src=x> [x](https://example.org)',
			]),
		];
		const body = 'Verified: `@someone` <b>, phpcs';
		const lines = buildReport({ files, body }).sections.flatMap(
			(found) => found.lines
		);

		// Outside the code spans, nothing of theirs is left.
		lines.forEach((line) => {
			assert.doesNotMatch(
				line.replace(/`[^`]*`/g, ''),
				/someone|<|\[x\]/
			);
		});
		assert.equal(lines.length, 3);
	});
});

describe('needsPatch', () => {
	for (const [filename, expected] of [
		['includes/a.php', true],
		['tests/test-a.php', true],
		['bin/a.test.mjs', true],
		['.github/workflows/php-checks.yml', true],
		['vendor/a/b.php', false],
		['package-lock.json', false],
		['README.md', false],
		['bin/check-report.mjs', false],
	]) {
		it(`${filename}: ${expected}`, () => {
			assert.equal(needsPatch(filename), expected);
		});
	}
});

describe('reportPullRequest', () => {
	const bot = { login: 'github-actions[bot]' };
	const encode = (json) => ({
		content: Buffer.from(JSON.stringify(json)).toString('base64'),
	});

	/**
	 * Stands in for the GitHub API.
	 *
	 * @param {object}   pull           What the pull request holds.
	 * @param {object[]} pull.files     Its changed files.
	 * @param {string}   pull.body      Its description.
	 * @param {object[]} pull.comments  Its comments.
	 * @param {object}   pull.contents  JSON files by `path@ref`.
	 * @returns {{api: Function, calls: Array}} The API, and each call made to it.
	 */
	const fakeGitHub = ({
		files = [],
		body = VERIFIED,
		comments = [],
		contents = {},
	}) => {
		const calls = [];
		const page = (items, path) => {
			const number = Number(
				new URL(path, 'https://example.org').searchParams.get('page')
			);

			return items.slice((number - 1) * 100, number * 100);
		};
		const api = async (method, path, sent) => {
			calls.push([method, path, sent]);

			if ('GET' !== method) {
				return {};
			}

			if ('/pulls/7' === path) {
				return { body, base: { sha: 'base' }, head: { sha: 'head' } };
			}

			if (path.startsWith('/pulls/7/files?')) {
				return page(files, path);
			}

			if (path.startsWith('/issues/7/comments?')) {
				return page(comments, path);
			}

			const file = path.match(/^\/contents\/(.+)\?ref=(.+)$/);

			if (file && `${file[1]}@${file[2]}` in contents) {
				return encode(contents[`${file[1]}@${file[2]}`]);
			}

			throw new Error(`${method} ${path} answered 404`);
		};

		return { api, calls };
	};

	const writes = (calls) => calls.filter(([method]) => 'GET' !== method);
	const deleted = [
		{ filename: 'tests/test-term-sync.php', status: 'removed' },
	];

	it('posts one comment when there is something to report', async () => {
		const { api, calls } = fakeGitHub({ files: deleted });
		const result = await reportPullRequest({ api, number: 7 });

		assert.equal(result.count, 1);
		assert.equal(result.action, 'created');
		assert.deepEqual(writes(calls), [
			['POST', '/issues/7/comments', { body: result.markdown }],
		]);
		contains(result.markdown, '`tests/test-term-sync.php` deleted');
	});

	it('posts nothing when there is nothing to report', async () => {
		const { api, calls } = fakeGitHub({ files: [modified('README.md')] });
		const result = await reportPullRequest({ api, number: 7 });

		assert.equal(result.count, 0);
		assert.equal(result.action, 'none');
		assert.deepEqual(writes(calls), []);
	});

	it('edits its earlier comment, and not a person’s that quotes it', async () => {
		const comments = [
			{ id: 1, user: { login: 'someone' }, body: `> ${MARKER}\nWhy?` },
			{ id: 2, user: bot, body: `${MARKER}\nAn earlier report.` },
		];
		const { api, calls } = fakeGitHub({ files: deleted, comments });
		const result = await reportPullRequest({ api, number: 7 });

		assert.equal(result.action, 'updated');
		assert.deepEqual(writes(calls), [
			['PATCH', '/issues/comments/2', { body: result.markdown }],
		]);
	});

	it('says so in its earlier comment once nothing is left to report', async () => {
		const comments = [
			{ id: 2, user: bot, body: `${MARKER}\nAn earlier report.` },
		];
		const { api, calls } = fakeGitHub({ comments });
		const result = await reportPullRequest({ api, number: 7 });

		assert.equal(result.count, 0);
		assert.equal(result.action, 'updated');
		contains(writes(calls)[0][2].body, 'Nothing to report');
	});

	it('leaves a comment that already says the same', async () => {
		const first = fakeGitHub({ files: deleted });
		const { markdown } = await reportPullRequest({
			api: first.api,
			number: 7,
		});
		const comments = [{ id: 2, user: bot, body: markdown }];
		const { api, calls } = fakeGitHub({ files: deleted, comments });

		assert.equal(
			(await reportPullRequest({ api, number: 7 })).action,
			'unchanged'
		);
		assert.deepEqual(writes(calls), []);
	});

	it('posts nothing on a dry run', async () => {
		const { api, calls } = fakeGitHub({ files: deleted });
		const result = await reportPullRequest({
			api,
			number: 7,
			dryRun: true,
		});

		assert.equal(result.count, 1);
		assert.equal(result.action, 'none');
		assert.ok(calls.every(([method]) => 'GET' === method));
		assert.ok(!calls.some(([, path]) => path.includes('/comments')));
	});

	it('reads every page of files and of comments', async () => {
		const files = Array.from({ length: 205 }, (_, index) => ({
			filename: `tests/test-${index}.php`,
			status: 'removed',
		}));
		const comments = [
			...Array.from({ length: 100 }, (_, id) => ({
				id,
				user: { login: 'someone' },
				body: 'A comment.',
			})),
			{ id: 500, user: bot, body: `${MARKER}\nAn earlier report.` },
		];
		const { api, calls } = fakeGitHub({ files, comments });
		const result = await reportPullRequest({ api, number: 7 });

		assert.equal(result.count, 205);
		assert.equal(writes(calls)[0][1], '/issues/comments/500');
	});

	it('compares scripts as they are at the base and at the head', async () => {
		const { api } = fakeGitHub({
			files: [modified('package.json'), modified('composer.json')],
			contents: {
				'package.json@base': { scripts: { test: 'node --test' } },
				'package.json@head': { scripts: { test: 'true' } },
				'composer.json@base': {
					scripts: { phpcs: 'vendor/bin/phpcs' },
				},
			},
		});
		const { markdown } = await reportPullRequest({ api, number: 7 });

		contains(
			markdown,
			'`package.json`: the `test` script changed from `node --test` to `true`'
		);
		contains(
			markdown,
			'`composer.json` changed, and its scripts could not be compared'
		);
	});

	it('reads a description that is null as empty', async () => {
		const { api } = fakeGitHub({
			files: [modified('README.md')],
			body: null,
		});
		const result = await reportPullRequest({ api, number: 7 });

		contains(result.markdown, 'has no `Verified:` line');
	});
});
