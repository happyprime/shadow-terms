// CI runs install-wp-tests.sh before PHPUnit, so what it downloads runs in
// every pull request's tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const script = readFileSync(
	new URL('./install-wp-tests.sh', import.meta.url),
	'utf8'
);

test('install-wp-tests.sh downloads only from WordPress.org over HTTPS', () => {
	const urls = script.match(/\b[a-z]+:\/\/[^\s"']+/gi) ?? [];
	assert.ok(urls.length > 0, 'install-wp-tests.sh has no URLs');

	const others = urls.filter((url) => {
		const { protocol, hostname } = new URL(url);
		return (
			protocol !== 'https:' || !/(?:^|\.)wordpress\.org$/.test(hostname)
		);
	});
	assert.deepEqual(others, []);
});
