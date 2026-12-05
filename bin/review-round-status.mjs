/**
 * Sets the `review-round` commit status on a pull request's head commit.
 *
 * Usage:
 *   node bin/review-round-status.mjs --pull-request <number> [--dry-run]
 *
 * It needs `GITHUB_TOKEN` and `GITHUB_REPOSITORY`. `--dry-run` prints the
 * status and sets nothing. `.github/workflows/review-round.yml` runs it, and
 * `bin/review-round.mjs` holds the rules.
 */
import { appendFileSync } from 'node:fs';
import { setReviewRoundStatus } from './review-round.mjs';

const args = process.argv.slice(2);
const number = args.includes('--pull-request')
	? args[args.indexOf('--pull-request') + 1]
	: undefined;

try {
	const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository } = process.env;
	const host = process.env.GITHUB_API_URL ?? 'https://api.github.com';

	if (!/^[1-9]\d*$/.test(number ?? '') || !token || !repository) {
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

	const dryRun = args.includes('--dry-run');
	const status = await setReviewRoundStatus({
		api,
		number: Number(number),
		dryRun,
	});
	const line = `\`${status.context}\` ${dryRun ? 'would be' : 'is'} ${status.state} on ${status.sha.slice(0, 7)}: ${status.description}`;

	process.stdout.write(`${line}\n`);

	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
	}
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
