import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
	CONTEXT,
	REVIEW_ROUND,
	isReviewRound,
	pullRequest,
	reportsError,
	runHook,
	section,
	setReviewRoundStatus,
} from './review-round.mjs';

const ROUND = '## Review round 1\n\nI ran `npm run verify`. It passed.';

let id = 0;

/**
 * Builds a comment as GitHub's "list issue comments" returns it.
 *
 * @param {string} body        Its text.
 * @param {string} association The author's association with the repository.
 * @param {object} user        The author.
 * @returns {object} The comment.
 */
const comment = (
	body,
	association = 'MEMBER',
	user = { login: 'someone', type: 'User' }
) => {
	id += 1;

	return {
		id,
		body,
		user,
		author_association: association,
		html_url: `https://github.com/o/r/pull/7#issuecomment-${id}`,
	};
};

const bot = { login: 'github-actions[bot]', type: 'Bot' };

describe('isReviewRound', () => {
	for (const body of [
		'## Review round 1',
		"## Review round 2 (author's own)",
		'\n\n## Review Round 3\nWhat it checked.',
		'##\tReview round',
	]) {
		it(`reads ${JSON.stringify(body)} as a review round`, () => {
			assert.equal(isReviewRound(body), true);
		});
	}

	for (const body of [
		'I did a review round and found nothing.',
		'Thanks.\n\n## Review round 1',
		'### Review round 1',
		'# Review round 1',
		'## Review rounds to come',
		'> ## Review round 1',
		null,
		undefined,
		42,
	]) {
		it(`does not read ${JSON.stringify(body)} as one`, () => {
			assert.equal(isReviewRound(body), false);
		});
	}
});

describe('setReviewRoundStatus', () => {
	/**
	 * Stands in for the GitHub API.
	 *
	 * @param {object[]} comments    The pull request's comments. The test can change them between calls.
	 * @param {object}   permissions Each login's permission on the repository; any other login is no collaborator.
	 * @returns {{api: Function, calls: Array}} The API, and each call made to it.
	 */
	const fakeGitHub = (comments, permissions = {}) => {
		const calls = [];
		const api = async (method, path, sent) => {
			calls.push([method, path, sent]);

			if ('POST' === method) {
				return {};
			}

			if ('/pulls/7' === path) {
				return {
					head: { sha: 'head' },
					base: {
						repo: {
							html_url: 'https://github.com/o/r',
							default_branch: 'trunk',
						},
					},
				};
			}

			if (path.startsWith('/issues/7/comments?')) {
				const page = Number(
					new URL(path, 'https://example.org').searchParams.get(
						'page'
					)
				);

				return comments.slice((page - 1) * 100, page * 100);
			}

			const login = path.match(
				/^\/collaborators\/([^/]+)\/permission$/
			)?.[1];

			if (login && permissions[decodeURIComponent(login)]) {
				return { permission: permissions[decodeURIComponent(login)] };
			}

			throw new Error(`${method} ${path} answered 404`);
		};

		return { api, calls };
	};

	/**
	 * Sets the status, and returns what was posted.
	 *
	 * @param {object[]} comments    The pull request's comments.
	 * @param {object}   permissions Each login's permission on the repository; any other login is no collaborator.
	 * @returns {Promise<object>} The status sent to GitHub.
	 */
	const statusFor = async (comments, permissions) => {
		const { api, calls } = fakeGitHub(comments, permissions);

		await setReviewRoundStatus({ api, number: 7 });

		const posts = calls.filter(([method]) => 'POST' === method);

		assert.equal(posts.length, 1);
		assert.equal(posts[0][1], '/statuses/head');

		return posts[0][2];
	};

	for (const association of ['MEMBER', 'OWNER', 'COLLABORATOR']) {
		it(`passes on a review round from a ${association}, and links to it`, async () => {
			const round = comment(ROUND, association);

			assert.deepEqual(await statusFor([comment('Looks good.'), round]), {
				context: CONTEXT,
				state: 'success',
				description: '1 review round, the last from someone.',
				target_url: round.html_url,
			});
		});
	}

	it('counts every round and links to the last', async () => {
		const last = comment('## Review round 2\nAgain.');
		const status = await statusFor([comment(ROUND), last]);

		assert.equal(
			status.description,
			'2 review rounds, the last from someone.'
		);
		assert.equal(status.target_url, last.html_url);
	});

	for (const [who, round] of [
		['a bot', comment(ROUND, 'NONE', bot)],
		[
			'a bot the API calls a member',
			comment(ROUND, 'MEMBER', { login: 'helper', type: 'Bot' }),
		],
		[
			'an account named as a bot',
			comment(ROUND, 'MEMBER', { login: 'helper[bot]' }),
		],
		['an outsider', comment(ROUND, 'NONE')],
		['a contributor', comment(ROUND, 'CONTRIBUTOR')],
		['a first-time contributor', comment(ROUND, 'FIRST_TIME_CONTRIBUTOR')],
		[
			'a member who mentions a review round below the start',
			comment(
				'Thanks. I will post a review round soon.\n\n## Review round 1'
			),
		],
	]) {
		it(`fails on a review round from ${who}`, async () => {
			assert.equal((await statusFor([round])).state, 'failure');
		});
	}

	for (const permission of ['admin', 'write']) {
		it(`passes on a round from a member GitHub reads as a contributor, who has ${permission} access`, async () => {
			const round = comment(ROUND, 'CONTRIBUTOR', {
				login: 'private-member',
				type: 'User',
			});
			const status = await statusFor([round], {
				'private-member': permission,
			});

			assert.equal(status.state, 'success');
			assert.equal(status.target_url, round.html_url);
		});
	}

	for (const permission of ['read', 'none']) {
		it(`fails on a round from a contributor with ${permission} access`, async () => {
			const status = await statusFor([comment(ROUND, 'CONTRIBUTOR')], {
				someone: permission,
			});

			assert.equal(status.state, 'failure');
		});
	}

	it('does not count a bot, whatever access it has, and does not ask', async () => {
		const { api, calls } = fakeGitHub([comment(ROUND, 'NONE', bot)], {
			[bot.login]: 'admin',
		});
		const status = await setReviewRoundStatus({ api, number: 7 });

		assert.equal(status.state, 'failure');
		assert.deepEqual(
			calls.filter(([, path]) => path.startsWith('/collaborators/')),
			[]
		);
	});

	it('asks about an author once, and only for a review round', async () => {
		const author = { login: 'private-member', type: 'User' };
		const { api, calls } = fakeGitHub(
			[
				comment('Looks good.', 'CONTRIBUTOR', {
					login: 'passer-by',
					type: 'User',
				}),
				comment(ROUND, 'CONTRIBUTOR', author),
				comment('## Review round 2', 'CONTRIBUTOR', author),
				comment(ROUND, 'MEMBER'),
			],
			{ 'private-member': 'write', 'passer-by': 'write' }
		);

		await setReviewRoundStatus({ api, number: 7 });

		assert.deepEqual(
			calls.filter(([, path]) => path.startsWith('/collaborators/')),
			[['GET', '/collaborators/private-member/permission', undefined]]
		);
	});

	it('fails on a pull request with no comments, and links to the rule', async () => {
		assert.deepEqual(await statusFor([]), {
			context: CONTEXT,
			state: 'failure',
			description:
				'No comment from the owner, a member or a collaborator starts with "## Review round". REVIEW.md asks for one.',
			target_url:
				'https://github.com/o/r/blob/trunk/REVIEW.md#each-review-round-goes-on-the-pull-request',
		});
	});

	for (const [how, change] of [
		[
			'edited so it no longer starts with the heading',
			(comments) => {
				comments[1] = {
					...comments[1],
					body: `Superseded.\n\n${ROUND}`,
				};
			},
		],
		['deleted', (comments) => comments.splice(1, 1)],
	]) {
		it(`fails once the only round is ${how}`, async () => {
			const comments = [comment('Looks good.'), comment(ROUND)];
			const { api, calls } = fakeGitHub(comments);
			const state = async () => {
				await setReviewRoundStatus({ api, number: 7 });

				return calls.at(-1)[2].state;
			};

			assert.equal(await state(), 'success');

			change(comments);

			assert.equal(await state(), 'failure');
		});
	}

	it('reads every page of comments', async () => {
		const comments = [
			...Array.from({ length: 100 }, () => comment('A comment.')),
			comment(ROUND),
		];

		assert.equal((await statusFor(comments)).state, 'success');
	});

	it('keeps the description within what GitHub takes', async () => {
		const login = 'a'.repeat(200);
		const status = await statusFor([comment(ROUND, 'MEMBER', { login })]);

		assert.ok(status.description.length <= 140);
	});

	it('sets nothing on a dry run', async () => {
		const { api, calls } = fakeGitHub([comment(ROUND)]);
		const status = await setReviewRoundStatus({
			api,
			number: 7,
			dryRun: true,
		});

		assert.equal(status.sha, 'head');
		assert.equal(status.state, 'success');
		assert.ok(calls.every(([method]) => 'GET' === method));
	});
});

describe('pullRequest', () => {
	it('names a pull request and its note, ignoring case', () => {
		assert.deepEqual(pullRequest('HappyPrime', 'Shadow-Terms', 88), {
			name: 'HappyPrime/Shadow-Terms#88',
			path: join('happyprime', 'shadow-terms', '88'),
		});
		assert.equal(
			pullRequest('o', 'r.js', '12')?.path,
			join('o', 'r.js', '12')
		);
	});

	for (const [what, parts] of [
		['an owner with a slash', ['../o', 'r', 1]],
		['a repository that is dots', ['o', '..', 1]],
		['a repository with a slash', ['o', 'r/../../x', 1]],
		['no owner', [undefined, 'r', 1]],
		['a number that is not whole', ['o', 'r', 1.5]],
		['a number that is not digits', ['o', 'r', '1e3']],
		['no number', ['o', 'r', undefined]],
		['zero', ['o', 'r', 0]],
		['a number in an array', ['o', 'r', ['7']]],
		['an empty string', ['o', 'r', '']],
		['"false"', ['o', 'r', 'false']],
	]) {
		it(`reads nothing from ${what}`, () => {
			assert.equal(pullRequest(...parts), null);
		});
	}
});

describe('reportsError', () => {
	for (const response of [
		'failed to create comment: POST https://api.github.com/...: 404 Not Found',
		'Error: Bad credentials',
		{ isError: true, content: [{ type: 'text', text: 'Not Found' }] },
		[{ type: 'text', text: 'failed to create comment' }],
	]) {
		it(`reads ${JSON.stringify(response)} as an error`, () => {
			assert.equal(reportsError(response), true);
		});
	}

	for (const response of [
		'{"id":"1","url":"https://github.com/o/r/pull/7#issuecomment-1"}',
		[{ type: 'text', text: '{"id":"1"}' }],
		{ content: [{ type: 'text', text: '{"id":"1"}' }] },
		undefined,
		{ unexpected: 'shape' },
	]) {
		it(`reads ${JSON.stringify(response)} as a success`, () => {
			assert.equal(reportsError(response), false);
		});
	}
});

describe('section', () => {
	const MARKDOWN = [
		'# Title',
		'',
		'Intro.',
		'',
		'## First',
		'',
		'One.',
		'',
		'```sh',
		'# not a heading',
		'```',
		'',
		'### Under first',
		'',
		'Still first.',
		'',
		'## First and more',
		'',
		'Second.',
		'',
		'# Next',
	].join('\n');

	it('reads up to the next heading of its level, past code and deeper headings', () => {
		assert.equal(
			section(MARKDOWN, 'First'),
			[
				'One.',
				'',
				'```sh',
				'# not a heading',
				'```',
				'',
				'### Under first',
				'',
				'Still first.',
			].join('\n')
		);
	});

	it('reads a top-level section to the next top-level heading', () => {
		assert.ok(section(MARKDOWN, 'Title').includes('Second.'));
		assert.ok(!section(MARKDOWN, 'Title').includes('Next'));
	});

	it('reads only a heading that matches in full', () => {
		assert.equal(section(MARKDOWN, 'Fir'), '');
		assert.equal(section(MARKDOWN, 'not a heading'), '');
		assert.equal(section('', 'First'), '');
	});

	it('reads Windows line ends', () => {
		const windows = MARKDOWN.replace(/\n/g, '\r\n');

		assert.equal(section(windows, 'First'), section(MARKDOWN, 'First'));
	});
});

describe('runHook', () => {
	let folder;

	beforeEach(() => {
		folder = mkdtempSync(join(tmpdir(), 'review-rounds-'));
	});

	afterEach(() => {
		rmSync(folder, { recursive: true, force: true });
	});

	const merge = (tool = { owner: 'o', repo: 'r', pullNumber: 7 }) =>
		JSON.stringify({
			hook_event_name: 'PreToolUse',
			tool_name: 'mcp__github__merge_pull_request',
			tool_input: tool,
		});
	const post = (body, response = '{"id":"1"}', number = 7) =>
		JSON.stringify({
			session_id: 'session',
			hook_event_name: 'PostToolUse',
			tool_name: 'mcp__github__add_issue_comment',
			tool_input: { owner: 'o', repo: 'r', issue_number: number, body },
			tool_response: response,
		});
	const note = join('o', 'r', '7');

	it('denies a merge with no review round, and names the rule', () => {
		const { hookSpecificOutput: output } = runHook('guard', merge(), {
			folder,
			rule: 'Post what a review round checked.',
		});

		assert.equal(output.hookEventName, 'PreToolUse');
		assert.equal(output.permissionDecision, 'deny');
		assert.ok(
			output.permissionDecisionReason.includes(
				`REVIEW.md, "${REVIEW_ROUND}": Post what a review round checked.`
			)
		);
		assert.ok(output.permissionDecisionReason.includes('o/r#7'));
	});

	it('records a review round, and then lets the merge through', () => {
		assert.equal(runHook('record', post(ROUND), { folder }), null);
		assert.equal(
			JSON.parse(readFileSync(join(folder, note), 'utf8')).session,
			'session'
		);
		assert.equal(runHook('guard', merge(), { folder }), null);
	});

	it('takes the pull request by number or digits, in any case', () => {
		runHook('record', post(ROUND, undefined, '7'), { folder });

		assert.equal(
			runHook('guard', merge({ owner: 'O', repo: 'R', pullNumber: 7 }), {
				folder,
			}),
			null
		);
	});

	it('records a round for one pull request only', () => {
		runHook('record', post(ROUND), { folder });

		assert.equal(
			runHook('guard', merge({ owner: 'o', repo: 'r', pullNumber: 8 }), {
				folder,
			}).hookSpecificOutput.permissionDecision,
			'deny'
		);
	});

	for (const [what, input] of [
		['a comment that is not a round', post('Looks good.')],
		[
			'a comment that mentions a round below the start',
			post('Thanks.\n\n## Review round 1'),
		],
		['a reaction with no body', post(undefined)],
		[
			'a round the tool failed to post',
			post(ROUND, 'failed to create comment'),
		],
	]) {
		it(`records nothing for ${what}`, () => {
			assert.equal(runHook('record', input, { folder }), null);
			assert.equal(existsSync(join(folder, note)), false);
		});
	}

	for (const [what, input] of [
		['input that is not JSON', 'not json'],
		['no input', ''],
		['no tool input', '{}'],
		['no pull request number', merge({ owner: 'o', repo: 'r' })],
		[
			'an owner that names a path',
			merge({ owner: '..', repo: 'r', pullNumber: 7 }),
		],
	]) {
		it(`lets a merge through on ${what}, and says so`, () => {
			const answer = runHook('guard', input, { folder });

			assert.deepEqual(Object.keys(answer), ['systemMessage']);
			assert.ok(answer.systemMessage.includes('let the call through'));
		});
	}

	it('says so when it cannot read a round it was given', () => {
		const input = JSON.stringify({
			tool_input: {
				owner: 'o/..',
				repo: 'r',
				issue_number: 7,
				body: ROUND,
			},
		});

		assert.ok(
			runHook('record', input, { folder }).systemMessage.includes(
				'recorded nothing'
			)
		);
		assert.ok(
			runHook('record', 'not json', { folder }).systemMessage.includes(
				'recorded nothing'
			)
		);
	});

	it('does nothing for a command it does not know', () => {
		const answer = runHook('merge', merge(), { folder });

		assert.deepEqual(Object.keys(answer), ['systemMessage']);
		assert.ok(answer.systemMessage.includes('no command'));
	});
});
