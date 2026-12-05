import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	buildChecks,
	cookieHeader,
	describeActions,
	describeExpected,
	describeGot,
	describeNames,
	describeTaxonomy,
	formatResult,
	logEntries,
	noteOtherEntries,
	otherRole,
	pluginErrors,
	result,
	runCheck,
	slugify,
	summarize,
	who,
} from './verify.mjs';

// A known mark that excuses one wrong answer.
const BUG = { got: '404', why: 'bug' };

test('verify.mjs checks the site when started through a symlink', () => {
	const dir = mkdtempSync(join(tmpdir(), 'verify-'));
	const link = join(dir, 'verify.mjs');

	symlinkSync(fileURLToPath(new URL('verify.mjs', import.meta.url)), link);

	try {
		// Nothing listens on port 9, so the script must fail.
		const run = spawnSync(process.execPath, [link], {
			encoding: 'utf8',
			env: { ...process.env, VERIFY_URL: 'http://127.0.0.1:9' },
		});

		assert.match(
			run.stdout,
			/^FAIL {2}site: expected http:\/\/127\.0\.0\.1:9/
		);
		assert.equal(run.status, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('who() names the role and how it signs in', () => {
	assert.equal(who('visitor'), 'visitor');
	assert.equal(who('author', 'cookie'), 'author by cookie');
	assert.equal(who('author', 'no-nonce'), 'author by cookie without nonce');
	assert.equal(who('editor', 'app'), 'editor by application password');
});

test("otherRole() never returns the role itself, so another user's post is never their own", () => {
	for (const role of [
		'subscriber',
		'contributor',
		'author',
		'editor',
		'administrator',
	]) {
		assert.notEqual(otherRole(role), role);
	}
});

test('slugify() matches the slug core gives a plain title', () => {
	assert.equal(slugify('Verify ab12cd Renamed'), 'verify-ab12cd-renamed');
});

test('describeTaxonomy() says whether the taxonomy is listed for post and shown in the UI', () => {
	const body = {
		organization_connect: {
			types: ['person', 'post'],
			visibility: { show_ui: true },
		},
	};

	assert.equal(
		describeTaxonomy(body, 'organization_connect'),
		'listed for post, show_ui true'
	);
	assert.equal(describeTaxonomy(body, 'contact_connect'), 'not listed');
	assert.equal(describeTaxonomy(null, 'contact_connect'), 'not listed');
});

test('describeActions() reads the assign and create links', () => {
	const body = { _links: { 'wp:action-assign-organization_connect': [] } };

	assert.equal(
		describeActions(body, 'organization_connect'),
		'assign link present, create link missing'
	);
	assert.equal(
		describeActions({}, 'organization_connect'),
		'assign link missing, create link missing'
	);
});

test('describeNames() sorts names and says when there are none', () => {
	assert.equal(describeNames([{ name: 'B' }, { name: 'A' }]), 'A, B');
	assert.equal(describeNames([]), 'no terms');
	assert.equal(describeNames({ code: 'rest_forbidden' }), 'no terms');
});

test('describeExpected() joins the status, the error code, and what the body shows', () => {
	assert.equal(
		describeExpected({ status: 403, code: 'rest_forbidden' }, {}),
		'403 rest_forbidden'
	);
	assert.equal(
		describeExpected(
			{ status: 200, shows: (f) => f.name },
			{ name: 'Acme' }
		),
		'200, Acme'
	);
});

test('describeGot() reads the body only when the status matches an expectation of what it shows', () => {
	const check = {
		expect: { status: 200, shows: 'term assigned' },
		read: () => 'term assigned',
	};
	const forbidden = {
		expect: { status: 403, code: 'rest_forbidden' },
		read: () => 'success undefined',
	};

	assert.equal(
		describeGot(check, { status: 200, code: '', body: {}, text: '{}' }, {}),
		'200, term assigned'
	);
	assert.equal(
		describeGot(
			check,
			{ status: 403, code: 'rest_forbidden', body: {}, text: '' },
			{}
		),
		'403 rest_forbidden'
	);
	assert.equal(
		describeGot(
			forbidden,
			{ status: 403, code: 'rest_forbidden', body: {}, text: '' },
			{}
		),
		'403 rest_forbidden'
	);
	assert.equal(
		describeGot(
			check,
			{ status: 200, code: '', body: undefined, text: '<b>Warning</b>' },
			{}
		),
		'200, not JSON: <b>Warning</b>'
	);
});

test('formatResult() prints PASS, FAIL, or KNOWN with what was expected and what came back', () => {
	assert.equal(
		formatResult(result({ name: 'a' }, '200', '200')),
		'PASS  a: expected 200; got 200'
	);
	assert.equal(
		formatResult(result({ name: 'a' }, '200', '403')),
		'FAIL  a: expected 200; got 403'
	);
	assert.equal(
		formatResult(result({ name: 'a', known: BUG }, '200', '404')),
		'KNOWN a: expected 200; got 404 (bug)'
	);
	assert.equal(
		formatResult(result({ name: 'a', known: BUG }, '200', '500')),
		'FAIL  a: expected 200; got 500'
	);
	assert.match(
		formatResult(result({ name: 'a', known: BUG }, '200', '200')),
		/^PASS {2}a: .*\n {6}note: this known failure passes now/
	);
});

test('summarize() fails the run on a failure, and on a known check that fails another way', () => {
	const pass = result({ name: 'a' }, '200', '200');
	const known = result({ name: 'b', known: BUG }, '200', '404');
	const fail = result({ name: 'c' }, '200', '500');
	const other = result({ name: 'd', known: BUG }, '200', '403');

	assert.deepEqual(summarize([pass, known]), {
		text: '2 checks: 1 passed, 0 failed, 1 known failures.',
		exitCode: 0,
	});
	assert.equal(summarize([pass, known, fail]).exitCode, 1);
	assert.deepEqual(summarize([pass, other]), {
		text: '2 checks: 1 passed, 1 failed, 0 known failures.',
		exitCode: 1,
	});
});

test('cookieHeader() keeps the last value of each cookie and drops the attributes', () => {
	const header = cookieHeader([
		'wordpress_abc=one; path=/wp-content/plugins; HttpOnly',
		'wordpress_abc=one; path=/wp-admin; HttpOnly',
		'wordpress_logged_in_abc=two; path=/; HttpOnly',
	]);

	assert.equal(header, 'wordpress_abc=one; wordpress_logged_in_abc=two');
});

test('pluginErrors() picks PHP errors that name a plugin file, with their stack traces', () => {
	const log = [
		'[05-Dec-2026 00:00:00 UTC] PHP Warning:  Undefined variable $x in /var/www/html/wp-content/plugins/shadow-terms/includes/sync.php on line 9',
		'[05-Dec-2026 00:00:01 UTC] PHP Deprecated:  Something in /var/www/html/wp-includes/functions.php on line 1',
		'[05-Dec-2026 00:00:02 UTC] PHP Fatal error:  Uncaught TypeError: bad in /var/www/html/wp-includes/taxonomy.php:10',
		'Stack trace:',
		'#0 /var/www/html/wp-content/plugins/shadow-terms/includes/api.php(59): get_term_by()',
		'[05-Dec-2026 00:00:03 UTC] PHP Notice:  Oops in /var/www/html/wp-content/mu-plugins/shadow-terms-demo.php on line 3',
		'[05-Dec-2026 00:00:04 UTC] PHP Deprecated:  Old in /var/www/html/wp-content/plugins/shadow-terms/includes/taxonomy.php on line 1',
		'[05-Dec-2026 00:00:05 UTC] shadow-terms/includes/sync.php was mentioned in a plain message',
		'',
	].join('\n');

	const entries = logEntries(log);
	const errors = pluginErrors(entries);

	assert.equal(entries.length, 6);
	assert.equal(errors.length, 4);
	assert.match(errors[0], /PHP Warning/);
	assert.match(
		errors[1],
		/PHP Fatal error[\s\S]*plugins\/shadow-terms\/includes\/api\.php/
	);
	assert.match(errors[2], /PHP Notice/);
	assert.match(errors[3], /PHP Deprecated/);
});

test('buildChecks() gives every check a unique name and something to compare', () => {
	const checks = buildChecks();
	const names = checks.map((check) => check.name);

	assert.equal(new Set(names).size, names.length);

	for (const check of checks) {
		assert.ok(
			Array.isArray(check.as) && check.as.length > 0,
			`${check.name} has no user`
		);

		if (check.run) {
			continue;
		}

		assert.equal(
			typeof check.request,
			'function',
			`${check.name} has no request`
		);
		assert.equal(
			typeof check.expect?.status,
			'number',
			`${check.name} has no status`
		);

		if (undefined !== check.expect.shows) {
			assert.equal(
				typeof check.read,
				'function',
				`${check.name} shows something it cannot read`
			);
		}
	}
});

test('buildChecks() asks the associate route as every role, both ways of signing in', () => {
	const names = buildChecks().map((check) => check.name);

	for (const role of [
		'subscriber',
		'contributor',
		'author',
		'editor',
		'administrator',
	]) {
		for (const auth of ['cookie', 'app']) {
			assert.ok(
				names.includes(
					`associate: ${who(role, auth)}, another user's post`
				),
				`no associate check for ${who(role, auth)}`
			);
		}
	}
});

test('buildChecks() marks only application password checks as known failures', () => {
	const known = buildChecks().filter((check) => check.known);

	assert.ok(known.length > 0);

	for (const check of known) {
		assert.equal(check.as[1], 'app', `${check.name} is marked known`);
	}
});

test("buildChecks() marks each known check with the answer it prints for the site's wrong answer", () => {
	const fixtures = { terms: { contact: 7 } };
	// What the site answers an application password, which is logged out at `init`.
	const answers = {
		'application password: author, contact_connect in the taxonomies for post':
			{ status: 200, code: '', body: { category: {} }, text: '{}' },
		'application password: author, contact_connect terms': {
			status: 404,
			code: 'rest_no_route',
			body: { code: 'rest_no_route' },
			text: '{}',
		},
		'application password: author, assigns a contact_connect term through own post':
			{
				status: 200,
				code: '',
				body: { id: 5, categories: [1] },
				text: '{}',
			},
	};
	const known = buildChecks().filter((check) => check.known);

	assert.deepEqual(
		known.map((check) => check.name).sort(),
		Object.keys(answers).sort()
	);

	for (const check of known) {
		const res = result(
			check,
			describeExpected(check.expect, fixtures),
			describeGot(check, answers[check.name], fixtures)
		);

		assert.match(formatResult(res), /^KNOWN /, check.name);
	}
});

/**
 * Stands in for the site. The associate route answers success and lists the
 * post, and every post holds the given organization_connect terms.
 *
 * @param {number[]} held The term IDs each post holds.
 * @returns {object} A site whose client answers each request.
 */
const fakeSite = (held) => {
	const answer = (body) => ({ status: 200, code: '', body, text: '{}' });
	const client = {
		async send(method, path, body) {
			if ('/shadow-terms/v1/associate' === path) {
				return answer({
					success: true,
					message: '',
					posts: [body.associatedPostId],
				});
			}

			if (path.startsWith('/wp/v2/posts/')) {
				return answer({ organization_connect: held });
			}

			const search = path.match(
				/^\/wp\/v2\/organization_connect\?search=([^&]+)/
			);

			if (search) {
				return answer([
					{ id: 99, name: decodeURIComponent(search[1]) },
				]);
			}

			return answer({});
		},
	};

	return { client: async () => client };
};

test('an associate check that expects success fails unless the post holds the term', async () => {
	const fixtures = {
		titles: { draft: 'Verify t Draft' },
		orgs: {
			acme: 1,
			draft: 2,
			'cookie own': 3,
			'cookie other': 4,
			'app own': 5,
			'app other': 6,
		},
		posts: { contributor: 11, author: 12, editor: 13, administrator: 14 },
		terms: {
			acme: 21,
			'cookie own': 23,
			'cookie other': 24,
			'app own': 25,
			'app other': 26,
		},
	};
	const succeeds = [
		...['cookie', 'app'].flatMap((auth) =>
			[
				['contributor', 'own post'],
				['author', 'own post'],
				['editor', 'own post'],
				['editor', "another user's post"],
				['administrator', 'own post'],
				['administrator', "another user's post"],
			].map(([role, post]) => `associate: ${who(role, auth)}, ${post}`)
		),
		"associate: editor by cookie, organization is another user's draft",
	];
	const checks = buildChecks().filter((check) =>
		succeeds.includes(check.name)
	);

	assert.equal(checks.length, succeeds.length);

	for (const check of checks) {
		const missing = await runCheck(fakeSite([]), check, fixtures);
		const held = await runCheck(
			fakeSite([...Object.values(fixtures.terms), 99]),
			check,
			fixtures
		);

		assert.equal(
			missing.pass,
			false,
			`${check.name} passes without the term`
		);
		assert.equal(held.pass, true, `${check.name}: got ${held.got}`);
	}
});

test('noteOtherEntries() shows the first five entries, one line each', () => {
	const entries = Array.from(
		{ length: 7 },
		(_, index) =>
			`[05-Dec-2026 00:00:0${index} UTC] PHP Notice:  Function register_taxonomy was called <strong>incorrectly</strong>. Entry ${index}. in /var/www/html/wp-includes/functions.php on line 6121`
	);

	entries[1] +=
		'\nStack trace:\n#0 /var/www/html/wp-settings.php(700): do_action()';

	const lines = noteOtherEntries(entries).split('\n');

	assert.equal(lines.length, 6);
	assert.match(lines[0], /^ {6}note: 7 other new entries in debug\.log\./);
	assert.deepEqual(
		lines.slice(1),
		entries.slice(0, 5).map((entry) => `      ${entry.split('\n')[0]}`)
	);
});
