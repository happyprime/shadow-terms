/**
 * Whether a pull request has had a review round.
 *
 * REVIEW.md, "Each review round goes on the pull request", says to post what
 * a review round checked and what it found as a comment on the pull request.
 * That comment starts with a heading like `## Review round 1`. Two checks
 * look for it:
 *
 * - The merge guard, two Claude Code hooks in `.claude/settings.json` that
 *   run `bin/review-round-hook.mjs`. After `mcp__github__add_issue_comment`
 *   posts a review round, `record` notes the pull request. Before
 *   `mcp__github__merge_pull_request` or `mcp__github__enable_pr_auto_merge`,
 *   `guard` refuses a pull request with no note.
 * - The `review-round` commit status, which
 *   `.github/workflows/review-round.yml` sets on each push and each comment
 *   by running `bin/review-round-status.mjs`. It also counts an author
 *   with write or admin access to the repository, whom GitHub's
 *   association can miss (`withRepositoryAccess()`).
 *
 * The guard has no GitHub access, so it sees only the rounds this checkout's
 * sessions posted with that tool. It cannot see a round posted on the web,
 * with `gh`, or from another clone, and it does not see a push after the
 * round. It does not stop a merge with `gh` or on the web, and nothing
 * does: the status is advisory, and `trunk` does not require it. The status
 * sees every comment, but it does not ask that the round came after the last
 * push either.
 *
 * A hook lets the call through when it cannot read its input or its notes,
 * and tells the person: a bug in a hook must not lock anyone out.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readAll } from './check-report.mjs';

const HEADING = /^\s*##[ \t]+review round\b/i;

/**
 * The comment authors whose review round counts: people the repository
 * trusts with its code, and no bot.
 */
export const MEMBERS = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/**
 * The commit status's name, which branch protection can require.
 */
export const CONTEXT = 'review-round';

/**
 * Where the notes go, in git's common directory. Every worktree of a
 * checkout shares it, so a round that an agent posts from a worktree counts
 * when the session that started it merges, and git never commits it.
 */
export const FOLDER = 'shadow-terms-review-rounds';

/**
 * REVIEW.md's section on review rounds, by its heading.
 */
export const REVIEW_ROUND = 'Each review round goes on the pull request';

/**
 * REVIEW.md's rule, for when the file cannot be read.
 */
export const RULE =
	'Post what a review round checked and what it found as a comment on the pull request.';

const MOST_DESCRIPTION = 140;

/**
 * Says whether a comment is a review round.
 *
 * @param {unknown} body The comment's text.
 * @returns {boolean} Whether it starts with a `## Review round` heading.
 */
export const isReviewRound = (body) =>
	'string' === typeof body && HEADING.test(body);

/**
 * Says whether a comment counts as a pull request's review round.
 *
 * @param {object} comment A comment, as GitHub's "list issue comments" returns it.
 * @returns {boolean} Whether it is a review round from a member.
 */
export const countsAsReviewRound = (comment) =>
	isReviewRound(comment?.body) &&
	MEMBERS.includes(comment?.author_association) &&
	'Bot' !== comment?.user?.type &&
	!String(comment?.user?.login ?? '').endsWith('[bot]');

/**
 * The repository permissions that count as being trusted with its code.
 * GitHub reports "maintain" as `write` here, and "triage" as `read`.
 */
export const TRUSTED_PERMISSIONS = ['admin', 'write'];

/**
 * Counts in the people GitHub's association leaves out.
 *
 * `author_association` is what the reader may see. The workflow's token
 * cannot see a private organization membership, so a member who keeps
 * theirs private reads as a contributor and their round would not count.
 * The repository's own answer does not depend on who asks: an author with
 * write or admin access there is treated as a collaborator.
 *
 * Only a review round whose author the association did not already admit
 * is asked about, once for each author. A lookup that fails leaves the
 * comment as it was and says so in the run's log.
 *
 * @param {Function} api      Calls the API on the repository.
 * @param {object[]} comments The comments.
 * @returns {Promise<object[]>} The comments, with those authors as `COLLABORATOR`.
 */
export const withRepositoryAccess = async (api, comments) => {
	const asked = new Map();
	const permissionOf = async (login) => {
		if (!asked.has(login)) {
			let permission = '';

			try {
				const answer = await api(
					'GET',
					`/collaborators/${encodeURIComponent(login)}/permission`
				);

				permission = answer?.permission ?? '';
			} catch (error) {
				// Said in the run's log: a lookup the token is refused
				// would otherwise fail the status with no sign of why.
				console.error(
					`Could not read the repository permission of ${login}: ${error?.message ?? error}`
				);
			}

			asked.set(login, permission);
		}

		return asked.get(login);
	};
	const result = [];

	for (const comment of comments) {
		const login = comment?.user?.login;
		const undecided =
			'string' === typeof login &&
			!countsAsReviewRound(comment) &&
			countsAsReviewRound({
				...comment,
				author_association: 'COLLABORATOR',
			});

		result.push(
			undecided && TRUSTED_PERMISSIONS.includes(await permissionOf(login))
				? { ...comment, author_association: 'COLLABORATOR' }
				: comment
		);
	}

	return result;
};

/**
 * Decides the `review-round` status from a pull request's comments.
 *
 * @param {object[]} comments The comments, oldest first.
 * @param {string}   ruleUrl  Where REVIEW.md's rule is, for a failure to link to.
 * @returns {{state: string, description: string, target_url: string}} The status.
 */
export const reviewRoundStatus = (comments, ruleUrl) => {
	const rounds = comments.filter(countsAsReviewRound);
	const last = rounds.at(-1);

	if (!last) {
		return {
			state: 'failure',
			description:
				'No comment from the owner, a member or a collaborator starts with "## Review round". REVIEW.md asks for one.',
			target_url: ruleUrl,
		};
	}

	const count = `${rounds.length} review ${1 === rounds.length ? 'round' : 'rounds'}`;

	return {
		state: 'success',
		description:
			`${count}, the last from ${last.user?.login ?? 'someone'}.`.slice(
				0,
				MOST_DESCRIPTION
			),
		target_url: last.html_url,
	};
};

/**
 * Sets the `review-round` status on a pull request's head commit.
 *
 * It reads the pull request and its comments through the API, never its
 * code, and reads them afresh each time. So an edited or deleted comment
 * counts as it is now.
 *
 * @param {object}   options        What to set.
 * @param {Function} options.api    Calls the API on the repository: `api( method, path, body )`, with a path such as `/pulls/7`.
 * @param {number}   options.number The pull request.
 * @param {boolean}  options.dryRun Whether to set nothing.
 * @returns {Promise<object>} The status, with the commit it is for as `sha`.
 */
export const setReviewRoundStatus = async ({ api, number, dryRun = false }) => {
	const pull = await api('GET', `/pulls/${number}`);
	const comments = await withRepositoryAccess(
		api,
		await readAll(api, `/issues/${number}/comments`)
	);
	const repository = pull.base?.repo;
	const status = {
		context: CONTEXT,
		...reviewRoundStatus(
			comments,
			repository &&
				`${repository.html_url}/blob/${repository.default_branch}/REVIEW.md#each-review-round-goes-on-the-pull-request`
		),
	};

	if (!dryRun) {
		await api('POST', `/statuses/${pull.head.sha}`, status);
	}

	return { sha: pull.head.sha, ...status };
};

/**
 * Names a pull request, and the note of its review round.
 *
 * @param {unknown} owner  The repository's owner.
 * @param {unknown} repo   The repository.
 * @param {unknown} number The pull request's number, as a number or digits.
 * @returns {{name: string, path: string}|null} `owner/repo#number`, and the note's path in `FOLDER`, lowercased as GitHub ignores case. Null when a part is not one GitHub allows, so no input names a path outside the folder.
 */
export const pullRequest = (owner, repo, number) => {
	const pull =
		['number', 'string'].includes(typeof number) &&
		/^\d+$/.test(String(number))
			? Number(number)
			: NaN;

	if (
		'string' !== typeof owner ||
		'string' !== typeof repo ||
		!/^[A-Za-z0-9-]+$/.test(owner) ||
		!/^[\w.-]+$/.test(repo) ||
		/^\.+$/.test(repo) ||
		!Number.isSafeInteger(pull) ||
		pull < 1
	) {
		return null;
	}

	return {
		name: `${owner}/${repo}#${pull}`,
		path: join(owner.toLowerCase(), repo.toLowerCase(), String(pull)),
	};
};

/**
 * Reads the text of a tool's response.
 *
 * @param {unknown} response A string, MCP content blocks, or an object that holds them.
 * @returns {string} The text, or nothing.
 */
const textOf = (response) => {
	if ('string' === typeof response) {
		return response;
	}

	const blocks = Array.isArray(response) ? response : response?.content;

	return Array.isArray(blocks)
		? blocks.map((block) => block?.text ?? '').join('\n')
		: '';
};

/**
 * Says whether a tool's response reports that the call failed.
 *
 * `PostToolUse` runs after a call succeeds, but a tool can answer with an
 * error as its result. When the response cannot be read, it counts as a
 * success, so the guard fails open.
 *
 * @param {unknown} response The tool's response.
 * @returns {boolean} Whether it is an error.
 */
export const reportsError = (response) =>
	true === response?.isError ||
	/^\s*(?:error|failed)\b/i.test(textOf(response));

/**
 * Reads one section of Markdown.
 *
 * A `#` line inside a fenced code block is not a heading.
 *
 * @param {string} markdown The text.
 * @param {string} title    The section's heading, without its `#`s.
 * @returns {string} What is under the heading, up to the next heading of the same or a higher level. Empty when there is no such heading.
 */
export const section = (markdown, title) => {
	const lines = String(markdown ?? '').split(/\r?\n/);
	const headings = [];
	let fenced = false;

	lines.forEach((line, index) => {
		if (/^\s*(?:```|~~~)/.test(line)) {
			fenced = !fenced;

			return;
		}

		const heading = !fenced && line.match(/^(#{1,6})[ \t]+(.*\S)/);

		if (heading) {
			headings.push({
				index,
				level: heading[1].length,
				title: heading[2],
			});
		}
	});

	const at = headings.findIndex((heading) => heading.title === title);

	if (at < 0) {
		return '';
	}

	const next = headings
		.slice(at + 1)
		.find((heading) => heading.level <= headings[at].level);

	return lines
		.slice(headings[at].index + 1, next?.index ?? lines.length)
		.join('\n')
		.trim();
};

/**
 * Writes why the guard refused a merge.
 *
 * @param {string} name The pull request, as `owner/repo#number`.
 * @param {string} rule REVIEW.md's section on review rounds.
 * @returns {string} The reason Claude reads.
 */
export const denyReason = (name, rule) =>
	[
		`The merge guard in \`.claude/settings.json\` refused this: no review round is recorded for ${name}.`,
		`REVIEW.md, "${REVIEW_ROUND}": ${rule}`,
		"Do the round first. Find each REVIEW.md row the diff triggers and do its check, without taking the author's word for one. Then post what the round checked and found with `mcp__github__add_issue_comment`, in a comment that starts with `## Review round <n>`. That records it, and the merge can go ahead.",
		'The guard sees only rounds this checkout posted with that tool. If a round is already on the pull request, ask the person before you merge. Never post a round you did not do.',
	].join('\n\n');

/**
 * Reads JSON, or nothing when it cannot be read.
 *
 * @param {string} text The JSON text.
 * @returns {unknown} The value, or null.
 */
const parse = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

/**
 * Answers one of the merge guard's hooks.
 *
 * `record` notes a review round that `mcp__github__add_issue_comment` posted.
 * `guard` refuses a merge of a pull request with no note.
 *
 * @param {string} command      `record` or `guard`.
 * @param {string} text         The hook's input, as Claude Code sends it.
 * @param {object} where        Where to look.
 * @param {string} where.folder The notes' folder.
 * @param {string} where.rule   REVIEW.md's section on review rounds.
 * @returns {object|null} The JSON to print, or null to print nothing and let the call through.
 */
export const runHook = (command, text, { folder, rule = RULE }) => {
	const input = parse(text);
	const tool = input?.tool_input;

	if ('record' === command) {
		if (!input) {
			return {
				systemMessage:
					'The review-round hook could not read its input, so it recorded nothing. If that comment was a review round, the merge guard will refuse to merge its pull request.',
			};
		}

		if (!isReviewRound(tool?.body) || reportsError(input.tool_response)) {
			return null;
		}

		const pull = pullRequest(tool.owner, tool.repo, tool.issue_number);

		if (!pull) {
			return {
				systemMessage:
					'The review-round hook could not read which pull request this review round is on, so it recorded nothing. The merge guard will refuse to merge it until a round is recorded.',
			};
		}

		const file = join(folder, pull.path);

		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(
			file,
			`${JSON.stringify({
				session: input.session_id ?? null,
				recorded: new Date().toISOString(),
			})}\n`
		);

		return null;
	}

	if ('guard' === command) {
		const pull = pullRequest(tool?.owner, tool?.repo, tool?.pullNumber);

		if (!pull) {
			return {
				systemMessage:
					'The review-round merge guard could not read which pull request this merges, so it let the call through. Check that a review round is posted on it.',
			};
		}

		if (existsSync(join(folder, pull.path))) {
			return null;
		}

		return {
			hookSpecificOutput: {
				hookEventName: 'PreToolUse',
				permissionDecision: 'deny',
				permissionDecisionReason: denyReason(pull.name, rule),
			},
		};
	}

	return {
		systemMessage: `The review-round hook has no command \`${command}\`, so it did nothing.`,
	};
};
