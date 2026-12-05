/**
 * Prints the check report for this branch, or posts it on a pull request.
 *
 * Usage:
 *   node bin/report-checks.mjs [--base <ref>] [--body <file>]
 *   node bin/report-checks.mjs --pull-request <number> [--dry-run]
 *
 * With no pull request, it compares the working tree with the commit where
 * this branch left `--base`, `origin/trunk` unless given, and prints what the
 * comment would say. `--body` names a file that holds a draft description, so
 * its `Verified:` line is read too.
 *
 * With a pull request, it reads the changes through the GitHub API and keeps
 * one comment on the pull request current. It needs `GITHUB_TOKEN` and
 * `GITHUB_REPOSITORY`. `--dry-run` prints the comment and posts nothing.
 * `.github/workflows/check-report.yml` runs it this way.
 *
 * `bin/check-report.mjs` holds what the report looks for.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	MARKER,
	SCRIPT_FILES,
	buildReport,
	needsPatch,
	renderReport,
	reportPullRequest,
} from './check-report.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);

/**
 * Reads an option's value from the command line.
 *
 * @param {string} name The option, such as `--base`.
 * @returns {string|undefined} The argument after it.
 */
const option = (name) =>
	args.includes(name) ? args[args.indexOf(name) + 1] : undefined;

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
	});

/**
 * Reads the `scripts` from JSON.
 *
 * @param {Function} read Returns the JSON text.
 * @returns {object|null} The scripts, or null when the text could not be read.
 */
const scriptsFrom = (read) => {
	try {
		return JSON.parse(read()).scripts ?? {};
	} catch {
		return null;
	}
};

/**
 * Lists what the working tree changes since a commit, as GitHub lists a pull
 * request's files.
 *
 * @param {string} from The commit.
 * @returns {object[]} The changed files, with a patch for each one the report reads.
 */
const changedFiles = (from) => {
	const statuses = { A: 'added', D: 'removed', R: 'renamed' };
	const fields = git('diff', '-M', '--name-status', '-z', from).split('\0');
	const files = [];

	// A rename is three fields: the status, the old name and the new one.
	for (let index = 0; index + 1 < fields.length;) {
		const status = statuses[fields[index][0]] ?? 'modified';
		const renamed = 'renamed' === status;
		const filename = fields[index + (renamed ? 2 : 1)];
		const file = { filename, status };

		if (renamed) {
			file.previous_filename = fields[index + 1];
		}

		if ('removed' !== status && needsPatch(filename)) {
			const diff = git(
				'diff',
				'-M',
				from,
				'--',
				...(renamed ? [file.previous_filename] : []),
				filename
			);

			file.patch = diff.slice(Math.max(0, diff.indexOf('\n@@') + 1));
		}

		files.push(file);
		index += renamed ? 3 : 2;
	}

	// A file git does not track yet is all new lines.
	git('ls-files', '--others', '--exclude-standard', '-z')
		.split('\0')
		.filter(Boolean)
		.forEach((filename) => {
			const file = { filename, status: 'added' };

			if (needsPatch(filename)) {
				const lines = readFileSync(`${root}${filename}`, 'utf8').split(
					'\n'
				);

				file.patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`;
			}

			files.push(file);
		});

	return files;
};

/**
 * Reports on the working tree.
 *
 * @returns {string} The report.
 */
const reportBranch = () => {
	const base = option('--base') ?? 'origin/trunk';
	const from = git('merge-base', base, 'HEAD').trim();
	const files = changedFiles(from);
	const draft = option('--body');
	const scripts = {};

	SCRIPT_FILES.filter((name) =>
		files.some((file) => file.filename === name)
	).forEach((name) => {
		scripts[name] = {
			base: scriptsFrom(() => git('show', `${from}:${name}`)),
			head: scriptsFrom(() => readFileSync(`${root}${name}`, 'utf8')),
		};
	});

	const report = buildReport({
		files,
		body: draft ? readFileSync(draft, 'utf8') : undefined,
		scripts,
	});

	return renderReport(
		report,
		`Compared with ${base} at ${from.slice(0, 7)}.${draft ? '' : ' Pass `--body <file>` to read a draft description.'}`
	);
};

/**
 * Reports on a pull request through the GitHub API.
 *
 * @param {string} number The pull request's number.
 * @returns {Promise<string>} The report.
 */
const reportOnGitHub = async (number) => {
	const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository } = process.env;
	const host = process.env.GITHUB_API_URL ?? 'https://api.github.com';

	if (!/^[1-9]\d*$/.test(number) || !token || !repository) {
		throw new Error(
			'Give a pull request number, and set GITHUB_TOKEN and GITHUB_REPOSITORY.'
		);
	}

	const api = async (method, path, body) => {
		const response = await fetch(`${host}/repos/${repository}${path}`, {
			method,
			headers: {
				accept: 'application/vnd.github+json',
				authorization: `Bearer ${token}`,
				'x-github-api-version': '2022-11-28',
				...(body ? { 'content-type': 'application/json' } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});

		if (!response.ok) {
			throw new Error(
				`${method} ${path} answered ${response.status}: ${await response.text()}`
			);
		}

		return response.json();
	};

	const { markdown, count, action } = await reportPullRequest({
		api,
		number: Number(number),
		dryRun: args.includes('--dry-run'),
	});

	console.error(
		`${count} ${1 === count ? 'line' : 'lines'} to report. Comment: ${action}.`
	);

	return markdown;
};

try {
	const number = option('--pull-request');
	const markdown = (
		number ? await reportOnGitHub(number) : reportBranch()
	).replace(`${MARKER}\n`, '');

	process.stdout.write(`${markdown}\n`);

	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
	}
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
