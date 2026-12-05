---
name: verify
description: Run Shadow Terms in WordPress and check what a change did with real requests as each role. Use before committing a change to plugin.php or anything under includes/, and to reproduce a bug before reporting or fixing it.
---

# Verify a change in a running site

PHPUnit can pass while the plugin is broken for a real request. The test suite
registers the shadow taxonomies once, logged out, and dispatches REST requests
inside one PHP process. `ShadowTerms\Taxonomy\register_taxonomy()` asks
`is_user_logged_in()` during `init` to decide whether a private post type's
shadow taxonomy is in the REST API. Only a real request shows who is logged in
at that moment. `npm run verify` makes those requests.

## 1. Install

```bash
npm ci
composer install
```

The sites run in Docker through wp-env. The first start pulls images and takes
a minute or two.

## 2. Start and seed the site

```bash
npm run env:start   # http://localhost:8940, admin / password
```

`env:start` runs `npm run env:seed`, which is safe to run again. The seed
creates:

- A user for each role. The login is the role (`subscriber`, `contributor`,
  `author`, `editor`) and the password is `password`. The administrator is
  `admin`.
- An application password, `LocalOnlyVerifyPassword`, for each of those users
  and for `admin`.
- Organizations, a public post type whose shadow terms go to posts and people.
- Contacts, a post type that is not publicly queryable and not in the REST API,
  whose shadow terms go to posts. Its one contact is "Jane Doe".

The demo post types live in `.dev/mu-plugins/shadow-terms-demo.php`.

## 3. Run verify

```bash
npm run verify
```

It takes a few seconds. It sends requests as a visitor, and as each role
signed in two ways: a login cookie with a REST nonce, as the block editor
does, and an application password, as an API client does. It creates its own
posts with titles that start with `Verify <run>`, and deletes them at the end,
so you can run it again without reseeding. Set `VERIFY_URL` to check a site
at another address.

It checks:

- What the editor's taxonomy panel reads for a post: the taxonomy list, the
  assign and create links, the term list, that nobody creates a shadow term by
  hand, and that a term can be assigned through the post's own route.
- `POST /shadow-terms/v1/associate` as each role, with their own post and
  another user's, and with bad IDs, a draft the user cannot read, a post that
  does not exist, and no login. After each call that should succeed, it reads
  the post back to see the term. For a draft organization, it publishes the
  draft first. Then the route's own failures: a post type with no shadow
  taxonomy, one that is not connected, and a published post with no title,
  which has no term.
- Who can read a contact's shadow terms.
- The life of a term: publish, rename, a new slug, unpublish, republish,
  delete.
- That an organization keeps its own term when another has its title, when
  its slug differs from its title, and when its title is emptied.
- That `wp-content/debug.log` gained no PHP error, warning, notice, or
  deprecation that names a file of the plugin. It prints the first five other
  new entries as notes. Read them: a `_doing_it_wrong()` notice the plugin
  causes names `wp-includes/functions.php`, not the plugin.

The command exits 1 when a check fails.

## 4. Read the result

Each line says what the check expected and what it got. A status comes with
the REST error code when there is one.

- `PASS`: the site answered as expected.
- `FAIL ... expected 403 rest_forbidden; got 200`: a permission check let the
  request through. The reverse, `expected 200; got 403`, means it refused a
  user it should allow. Start at `can_associate_posts()` or
  `Terms_Controller`.
- `FAIL ... got 404 rest_no_route`: the route does not exist for that request.
  For a shadow taxonomy, it was not in the REST API when `rest_api_init` ran,
  so look at `register_taxonomy()` and who was logged in during `init`.
- `FAIL ... expected 200, <something>; got 200, <something else>`: the request
  worked but the answer is wrong: a missing term, a missing link, or a term
  that replaced another.
- `FAIL ... got error: <method> <path> returned <status>`: a check with
  several requests failed part way, at the request it names.
- `FAIL ... not JSON: <text>`: PHP printed into the response. Read debug.log.
- `FAIL setup: ...`: the run could not create its content. "could not log in"
  or "Run npm run env:seed" means the users or the contact are missing.
- `FAIL cleanup: ...`: content of the run is left on the site. Remove it in
  wp-admin. Its titles start with `Verify <run>`.
- `FAIL php: ...`: the plugin logged a PHP error during the run. The line
  shows the first one.
- `KNOWN ...`: the check got the wrong answer that its `known` mark in
  `bin/verify.mjs` names. It does not change the exit code. The text in
  parentheses names the bug. Any other wrong answer from that check is a
  `FAIL`. If a marked check prints `PASS` with a note, the bug is fixed:
  remove the mark.

The `KNOWN` lines come from one bug. Core accepts an application
password only after `REST_REQUEST` is defined, and that happens after `init`.
So during `init` the request is logged out, the contact taxonomy registers
without REST, and an API client gets `404 rest_no_route` for it, even as a
user who can assign its terms.

### PHP errors

PHP errors from REST requests are not printed in the JSON. They go to the
site's `wp-content/debug.log`:

```bash
npm run env:cli -- tail -n 50 wp-content/debug.log
```

## 5. Go further by hand

`verify` checks REST answers. For a change to what someone sees in the editor,
look at it:

1. Log in at `http://localhost:8940/wp-login.php` as `author` / `password`.
   Use a private window for each user.
2. Open `http://localhost:8940/wp-admin/post-new.php`.
3. In the sidebar, find the Organizations and Contacts panels. Each lists terms
   with checkboxes and has no "Add New" button. Check a term, save, reload, and
   see that it stays checked.
4. Publish an organization at
   `http://localhost:8940/wp-admin/post-new.php?post_type=organization` and see
   its term appear in the post's Organizations panel.

For a one-off check, run PHP as a named user. WP-CLI sets the user before
`init`, so the taxonomies register as they do for that user's requests:

```bash
npm run env:cli -- wp --user=author eval 'var_dump( get_taxonomy( "contact_connect" )->show_in_rest );'
npm run env:cli -- wp --user=subscriber eval 'echo rest_do_request( "/wp/v2/contact_connect" )->get_status();'
```

To keep a new check, add an entry to the matching builder in
`bin/verify.mjs`:

```js
{
	name: 'private: editor by cookie, one contact_connect term',
	as: [ 'editor', 'cookie' ],
	request: ( f ) => get( `/wp/v2/contact_connect/${ f.terms.contact }` ),
	expect: { status: 200 },
},
```

For a bug report, reproduce the bug here first and put the steps and what you
saw in the issue. If you could not reproduce it, say "found by reading, not
run".

## 6. Say how you verified

End the pull request's Testing section with a `Verified:` line. Write
`verify` on it when you ran `npm run verify` on a running site and read its
output. A change to `plugin.php` or anything under `includes/` needs it,
because no pull request check runs the plugin in a real request.

```
Verified: phpcs, phpstan, phpunit, verify
```

The other names are `phpunit:multisite` (`npm run test:php:multisite`),
`phpunit:floor` (`npm run test:php:floor`, after `npm run env:floor:start`),
`node` (`npm test`), and `none (why)`. If a check failed and you did not fix
it, say which one. Never write that a change works because PHPUnit passed when
the change depends on who is logged in.

## 7. Stop the site

```bash
npm run env:stop              # keeps the database
npm run env:destroy -- --force   # removes the site and its database
npm run env:test:stop         # the PHPUnit site
npm run env:floor:stop        # the floor site
```
