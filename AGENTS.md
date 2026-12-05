# Working on Shadow Terms

The plugin is `plugin.php` and `includes/`. It has no build step. A release
ships those, `readme.txt` and `LICENSE`.

## Tooling

* Use Node 24, as CI does. Run `npm ci`, not `npm install`, so
  `node_modules` matches `package-lock.json`.
* Run `composer install`. Composer resolves packages for PHP 7.4
  (`config.platform` in `composer.json`), so `vendor/` runs on the floor too.
* `node_modules` holds wp-env, which runs each site in Docker, and the
  `package.json` linter. `vendor/` holds PHPCS, PHPStan and PHPUnit. The
  plugin loads neither.
* Name the checkout's directory `shadow-terms`. wp-env mounts the plugin
  under that name, and `npm run env:seed` and `npm run test:php` run in
  `wp-content/plugins/shadow-terms`.

## What runs where

| Check | On your machine | On a pull request |
| --- | --- | --- |
| `phpcs`, `phpstan` | `composer phpcs`, `composer phpstan` | Yes, on PHP 8.4 |
| `lint:package` | `npm run lint:package` | Yes |
| `node` | `npm test` | Yes |
| `phpunit` | `npm run test:php`, in Docker | Yes: PHP 8.4, WordPress latest and trunk, single site |
| `phpunit:multisite` | `npm run test:php:multisite`, in Docker | No |
| `phpunit:floor` | `npm run test:php:floor`, in Docker | No. `php-floor.yml` runs it every night on `trunk` |
| `verify` | `npm run verify`, with the dev site running | No |
| Plugin Check | No | Yes |
| The Stop hook | Yes, in Claude Code | No |
| The check report | `npm run check:report` | Yes, as a comment |

`php-checks.yml`, `js-checks.yml` and `plugin-check.yml` call workflows in
`happyprime/workflows`, and `happyprime/projects` syncs them here. Do not
edit them in this repository.

## Linting and formatting

* `composer phpcs` checks PHP against the HappyPrime ruleset: the WordPress
  standards and PHP 7.4 compatibility.
* `composer phpcbf` fixes what it can. Run it after each PHP change.
* `composer phpstan` runs PHPStan at level 8 over `plugin.php`, `includes/`
  and `tests/`.
* `npm run lint:package` lints `package.json`.
* End inline comments with a period.

## When a check fails

* Fix the cause. Never skip, disable or loosen a check to make it pass: no
  new `phpcs:ignore`, `@phpstan-ignore`, `ignoreErrors` entry or
  `markTestSkipped()`, and no edit to the check's configuration. The one
  exception is a check that is wrong for that line. Then a comment on the
  line says why, and so does the pull request.
* After three failed attempts to make the same check pass, stop and ask a
  person. Say what you tried and what each attempt showed.
* `.claude/settings.json` holds a Stop hook. When a Claude Code turn ends, it
  runs PHPCS and PHPStan on changed PHP, `npm test` when a file under `bin/`
  or one the tests read changed (`plugin.php`, `readme.txt`,
  `.wp-env.floor.json`), and `npm run lint:package` when `package.json` or
  `.npmpackagejsonlintrc.json` changed. It does not run PHPUnit. It skips a check whose tool is not installed and names it.
  It sends a failure back twice. The third ends the turn and tells the person.
* The check report comments on a pull request that changes a check's
  configuration or what the dev site loads, deletes or skips a test, or adds
  an ignore comment. It also comments when the `Verified:` line is missing,
  or when `plugin.php` or `includes/` changed and the line does not name
  `verify`. It runs the copy already on `trunk`, so a pull request cannot
  change what it reports. `npm run check:report` prints the report for your
  branch before you push.

## Tests

* PHPUnit runs in Docker on its own wp-env site, `.wp-env.tests.json`. The
  WordPress test suite drops and recreates tables, so it must never point at
  the dev site. Run `npm run env:test:start` once, then `npm run test:php`.
  It runs this checkout's `vendor/bin/phpunit`, so run `composer install`
  first.
* Pull requests run PHPUnit on the runner, not in wp-env, through
  `composer phpunit`.
* `npm run test:php:multisite` runs the suite on the same site with
  `WP_MULTISITE=1`. Run it after a change to a capability check: on a
  network, a super admin passes every check.
* The floor is PHP 7.4 and WordPress 5.9: `Requires PHP` and
  `Requires at least` in `plugin.php` and `readme.txt`. `bin/floor.test.mjs`
  fails when those and `.wp-env.floor.json` disagree. `npm run env:floor:start`,
  then `npm run test:php:floor`, runs PHPUnit there on `.wp-env.floor.json`.
  Pull requests do not run it. `.github/workflows/php-floor.yml` runs it
  every night on `trunk`, and reads the floor from `plugin.php`. Run it
  yourself before a release, and after a change that calls a WordPress
  function or argument newer than 5.9.
* Test code must run on PHP 7.4 too. PHPCS checks its syntax against 7.4.
  Only the floor run executes it.
* A new or rewritten assertion must be shown to fail. Break the behavior it
  checks, run the test, see it fail, and put the code back. Say in the pull
  request what you broke.
* `ShadowTerms\Taxonomy\register()` runs once, at `init`, before any test and
  with no user logged in. For a post type that is neither publicly queryable
  nor in REST, `register_taxonomy()` then leaves the taxonomy out of REST. A
  test of REST visibility must log in its user, call
  `\ShadowTerms\Taxonomy\register_taxonomy()` again, and rebuild the REST
  server, as `start_rest_as()` in `tests/test-rest-terms.php` does.
  Otherwise it tests what a visitor's registration serves.

## Verify a change on a running site

PHPUnit dispatches REST requests with `rest_do_request()`, inside one PHP
process, as whichever user `wp_set_current_user()` set. It cannot show what a
real request from a logged-in browser or an API client gets: a cookie login,
the REST nonce, or a user who is logged in at `init` and anonymous when the
route runs (#79).

Before committing a change to `plugin.php` or `includes/`, follow
`.claude/skills/verify/SKILL.md`: start the dev site with `npm run env:start`,
run `npm run verify`, and read the output. Check that a line covers what you
changed.

## Review

* @REVIEW.md lists what to check by what a diff touches. Before you open a
  pull request, and when you review one, do the check in each row the diff
  triggers.
* Post each review round on the pull request. REVIEW.md says how, and what to
  do when a bug gets past review.
* The merge guard in `.claude/settings.json` sees only Claude Code's GitHub
  tools. A round posted with `gh pr comment` is not recorded, and
  `gh pr merge` is not guarded. The `review-round` status sees every comment.

## Project management

* Issues and plans are in GitHub. Use `gh` to read and file them.
* Reproduce a bug before you report it: a failing test, or the request and
  what the running site returned. When you could not, say "found by reading,
  not run" in the issue.
* In a bug report, say which check should have caught it. REVIEW.md has the
  line to add.
* End a pull request's Testing section with a `Verified:` line that names the
  checks that ran after your last change and passed, as
  `.github/pull_request_template.md` shows:
  `Verified: phpcs, phpstan, phpunit, verify`, or
  `Verified: none (docs only)`.
* A change to `plugin.php` or `includes/` needs `verify` on that line. No pull
  request check runs the plugin in a real request.

## Public repository

Shadow Terms is public on GitHub and wordpress.org. No client names or
private project names in code, tests, commits, branch names, issues or pull
requests. Use `example.org` for a domain.

## Releases

* The version is in `plugin.php` (`Version`), `readme.txt` (`Stable tag`),
  `package.json` and `package-lock.json`. The changelog is in `readme.txt` and
  `README.md`.
* Pushing a tag runs `.github/workflows/deploy-to-wp.yml`, which deploys to
  wordpress.org. Any tag does. Tags are the bare version, such as `1.2.3`.
* Each push to `trunk` runs `.github/workflows/deploy-to-readme.yml`, which
  sends `readme.txt` and `.wordpress-org/` to wordpress.org.
* `.distignore` decides what ships: every file it does not list. Add each new
  development file to it, or the next release ships it.
