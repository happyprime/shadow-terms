/**
 * The merge guard: two Claude Code hooks that hold a session to REVIEW.md's
 * rule that each review round goes on the pull request.
 *
 * `.claude/settings.json` runs it as:
 *
 * - `node bin/review-round-hook.mjs record`, on `PostToolUse` for
 *   `mcp__github__add_issue_comment`. When the comment starts with
 *   `## Review round`, it notes the pull request in git's common directory.
 * - `node bin/review-round-hook.mjs guard`, on `PreToolUse` for
 *   `mcp__github__merge_pull_request` and `mcp__github__enable_pr_auto_merge`.
 *   It denies the call unless the pull request has a note.
 *
 * It reads the hook's JSON from standard input, answers with JSON on
 * standard output, and always exits 0. When it cannot read its input, find
 * git, or write a note, it lets the call through and tells the person.
 * `bin/review-round.mjs` says what the guard cannot see.
 *
 * Try it:
 *   echo '{"tool_input":{"owner":"o","repo":"r","pullNumber":1}}' | node bin/review-round-hook.mjs guard
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	FOLDER,
	REVIEW_ROUND,
	RULE,
	runHook,
	section,
} from './review-round.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const command = process.argv[2];

/**
 * Finds the notes' folder, in git's common directory.
 *
 * @returns {string} Its absolute path.
 */
const folder = () =>
	resolve(
		root,
		execFileSync('git', ['rev-parse', '--git-common-dir'], {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim(),
		FOLDER
	);

/**
 * Reads REVIEW.md's section on review rounds.
 *
 * @returns {string} The section, or the rule alone when it cannot be read.
 */
const rule = () => {
	try {
		return (
			section(readFileSync(`${root}REVIEW.md`, 'utf8'), REVIEW_ROUND) ||
			RULE
		);
	} catch {
		return RULE;
	}
};

let output;

try {
	output = runHook(command, readFileSync(0, 'utf8'), {
		folder: folder(),
		rule: rule(),
	});
} catch (error) {
	output = {
		systemMessage:
			'guard' === command
				? `The review-round merge guard could not run, so it let the merge through: ${error.message}`
				: `The review-round hook could not record this comment: ${error.message}`,
	};
}

if (output) {
	process.stdout.write(`${JSON.stringify(output)}\n`);
}
