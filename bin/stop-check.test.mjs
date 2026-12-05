import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	ATTEMPTS,
	WATCHED,
	blockReason,
	clip,
	decide,
	needs,
	plan,
	releaseMessage,
} from './stop-check.mjs';

const failing = { passed: false, session: 'a', fingerprint: 'f2' };

describe('decide', () => {
	it('stores what passed, and clears the count', () => {
		assert.deepEqual(
			decide({
				passed: true,
				active: true,
				session: 'a',
				fingerprint: 'f2',
				state: { session: 'a', passed: 'f1', failures: 2 },
			}),
			{
				action: 'pass',
				attempt: 0,
				state: { session: 'a', passed: 'f2', failures: 0 },
			}
		);
	});

	it('sends the turn back twice, then lets it end', () => {
		let state = { session: 'a', passed: 'f1', failures: 0 };
		const actions = [false, true, true].map((active) => {
			const decision = decide({ ...failing, active, state });

			state = decision.state;

			return [decision.action, decision.attempt];
		});

		assert.deepEqual(actions, [
			['block', 1],
			['block', 2],
			['release', ATTEMPTS],
		]);
		// What last passed is kept, so an unchanged tree is not run again.
		assert.deepEqual(state, { session: 'a', passed: 'f1', failures: 3 });
	});

	it('starts the count again at a turn no hook sent back', () => {
		const state = { session: 'a', passed: null, failures: 2 };
		const decision = decide({ ...failing, active: false, state });

		assert.equal(decision.action, 'block');
		assert.equal(decision.attempt, 1);
	});

	for (const [why, state] of [
		['nothing was stored', null],
		['another session stored it', { session: 'b', failures: 1 }],
		['the count is not a number', { session: 'a', failures: 'x' }],
	]) {
		it(`lets a sent-back turn end when ${why}`, () => {
			const decision = decide({ ...failing, active: true, state });

			assert.equal(decision.action, 'release');
			assert.equal(decision.attempt, ATTEMPTS);
		});
	}
});

describe('plan', () => {
	const ALL_PHP = [
		['composer', 'phpcs'],
		['composer', 'phpstan'],
	];
	const changed = (...paths) =>
		paths.map((path) => ({ path, deleted: false }));

	it('runs PHPCS on the changed PHP it styles, and PHPStan once for what it analyses', () => {
		assert.deepEqual(
			plan(
				changed(
					'includes/sync.php',
					'plugin.php',
					'tests/test-term-sync.php',
					'.dev/seed.php',
					'vendor/a/b.php',
					'includes/build/index.asset.php'
				)
			),
			[
				['npm', 'test'],
				[
					'composer',
					'phpcs',
					'--',
					'.dev/seed.php',
					'includes/sync.php',
					'plugin.php',
					'tests/test-term-sync.php',
				],
				['composer', 'phpstan'],
			]
		);
	});

	it('runs no PHPStan for PHP it does not analyse', () => {
		assert.deepEqual(plan(changed('.dev/mu-plugins/demo.php')), [
			['composer', 'phpcs', '--', '.dev/mu-plugins/demo.php'],
		]);
	});

	it('runs npm test when a file under bin changed', () => {
		assert.deepEqual(plan(changed('bin/stop-check.mjs')), [
			['npm', 'test'],
		]);
		assert.deepEqual(plan(changed('bin/install-wp-tests.sh')), [
			['npm', 'test'],
		]);
	});

	it('runs npm test when a file the floor test reads changed', () => {
		assert.deepEqual(plan(changed('readme.txt')), [['npm', 'test']]);
		assert.deepEqual(plan(changed('.wp-env.floor.json')), [
			['npm', 'test'],
		]);
		assert.deepEqual(plan(changed('plugin.php')), [
			['npm', 'test'],
			['composer', 'phpcs', '--', 'plugin.php'],
			['composer', 'phpstan'],
		]);
	});

	it('runs lint:package when its rules changed', () => {
		assert.deepEqual(plan(changed('.npmpackagejsonlintrc.json')), [
			['npm', 'run', 'lint:package'],
		]);
	});

	it('runs npm test and lint:package when package.json changed', () => {
		assert.deepEqual(plan(changed('package.json')), [
			['npm', 'test'],
			['npm', 'run', 'lint:package'],
		]);
	});

	it('runs every language a change touches', () => {
		assert.deepEqual(
			plan(changed('includes/api.php', 'bin/check-report.mjs')),
			[
				['npm', 'test'],
				['composer', 'phpcs', '--', 'includes/api.php'],
				['composer', 'phpstan'],
			]
		);
	});

	for (const path of [
		'phpcs.xml.dist',
		'phpstan.neon.dist',
		'composer.json',
		'composer.lock',
	]) {
		it(`runs every PHP check when ${path} changed`, () => {
			assert.deepEqual(plan(changed('includes/api.php', path)), ALL_PHP);
		});
	}

	it('runs PHP in full when a PHP file was deleted', () => {
		assert.deepEqual(
			plan([
				...changed('includes/api.php'),
				{ path: 'includes/old.php', deleted: true },
			]),
			ALL_PHP
		);
		assert.deepEqual(
			plan([{ path: '.dev/old.php', deleted: true }]),
			ALL_PHP
		);
	});

	it('runs nothing when no file a check reads changed', () => {
		assert.deepEqual(plan(changed('README.md', '.wp-env.json')), []);
		assert.deepEqual(plan(changed('package-lock.json')), []);
		assert.deepEqual(plan([]), []);
	});

	it('watches each file outside bin that a planned check reads', () => {
		for (const path of [
			'package.json',
			'.npmpackagejsonlintrc.json',
			'readme.txt',
			'.wp-env.floor.json',
			'phpcs.xml.dist',
			'phpstan.neon.dist',
			'composer.json',
			'composer.lock',
		]) {
			assert.ok(WATCHED.includes(path), `${path} is not watched`);
		}
	});
});

describe('needs', () => {
	for (const [command, file] of [
		[['composer', 'phpcs', '--', 'includes/api.php'], 'vendor/bin/phpcs'],
		[['composer', 'phpcs'], 'vendor/bin/phpcs'],
		[['composer', 'phpstan'], 'vendor/bin/phpstan'],
		[['npm', 'run', 'lint:package'], 'node_modules/.bin/npmPkgJsonLint'],
	]) {
		it(`${JSON.stringify(command)} needs ${file}`, () => {
			assert.equal(needs(command).file, file);
		});
	}

	it('needs nothing for npm test, which runs on Node alone', () => {
		assert.equal(needs(['npm', 'test']), null);
	});

	it('says how to install each', () => {
		assert.equal(
			needs(['composer', 'phpstan']).install,
			'composer install'
		);
		assert.equal(needs(['npm', 'run', 'lint:package']).install, 'npm ci');
	});
});

describe('clip', () => {
	it('keeps short output whole', () => {
		assert.equal(clip('\n one error \n'), 'one error');
	});

	it('removes colour codes', () => {
		assert.equal(
			clip('\u001b[31mERROR\u001b[0m | \u001b[1mMissing\u001b[0m'),
			'ERROR | Missing'
		);
	});

	it('keeps the end of long output, from the start of a line', () => {
		const lines = Array.from(
			{ length: 2000 },
			(_, index) => `line ${index}`
		);
		const clipped = clip(lines.join('\n'));

		assert.ok(clipped.length < 6100);
		assert.ok(clipped.startsWith('[…]\nline '));
		assert.ok(clipped.endsWith('line 1999'));
	});
});

describe('messages', () => {
	const failed = [
		{ command: 'composer phpcs', output: '1 error' },
		{ command: 'npm test', output: '2 failed' },
	];

	it('tells Claude what failed, which attempt it is, and not to loosen the check', () => {
		const reason = blockReason(failed, 2);

		assert.ok(reason.includes('`composer phpcs` and `npm test` failed.'));
		assert.ok(reason.includes('failed attempt 2 of 3'));
		assert.ok(reason.includes('Do not turn a rule off'));
		assert.ok(
			reason.includes('$ composer phpcs\n1 error\n\n$ npm test\n2 failed')
		);
	});

	it('tells the person the turn ended without a fix', () => {
		assert.ok(
			releaseMessage([failed[1]]).includes(
				'`npm test` still failed after 3 attempts'
			)
		);
	});
});
