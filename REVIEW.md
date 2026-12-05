# Review checklist

What to check in a change, by what the change touches. Each row is here
because a bug of that kind reached `trunk`, and the last column names those
bugs.

## How to use it

- **Before you open a pull request**, find each row your diff triggers and do
  its check. Say what you found under `## Testing`.
- **When you review**, do the same. Do not take the author's word for a row:
  run the check, or ask for what it printed.
- A row applies when the diff matches its trigger at all, even by one line.
- A check that names a command means run it. Reading the code is not the
  check.

## Checks

| When the diff touches | Check | It escaped in |
| --- | --- | --- |
| A call to `wp_set_object_terms()` | Pass `true` for `$append`. One `{post_type}_connect` taxonomy holds the term of every published post of that type, so a connected post can hold several. Give a post two shadow terms, run the path, and check it keeps both. The paths are the associate route, publishing a post with stored associations, and recreating a missing term. `tests/test-multi-association.php` has a test for each. | #67 |
| What the associate route returns, or a `WP_Query` the plugin builds | `success: true` must mean the term is on the post. Call the route for a published post whose term was deleted, and for one whose term name no longer matches its title. Check for the `WP_Error` that `wp_insert_term()`, `wp_update_term()` and `wp_set_object_terms()` can return. Set `posts_per_page`: without it, `WP_Query` stops at the site's setting, 10 by default, and the caller cannot tell. Associate 11 posts and count `posts`. | #68, #83 |
| `can_associate_posts()`, or any REST route's `permission_callback` | For each ID the request takes, ask who may name it. Call the route as a visitor, subscriber, contributor, author and editor, with each of `postId` and `associatedPostId` set to the user's own post, another user's post, another user's draft, a private post, a trashed post and an ID that does not exist. A user must be able to edit the post whose terms change and read the post whose stored list changes. A missing post is refused, not a fatal error. Run `npm run test:php` and `npm run verify`. | #73, #85 |
| Who can read shadow terms: the arguments in `Taxonomy\register_taxonomy()`, `Terms_Controller`, or `shadow_terms_register_taxonomy_args` | A shadow term's name is a post's title. For a public post type, and for one that is neither publicly queryable nor in REST, request `/wp/v2/{post_type}_connect`, one term, and a connected post with `?_embed`. Do it as a visitor, a subscriber and an author, then with a login cookie and no `X-WP-Nonce`. WordPress counts that last request as logged in at `init`, where the taxonomy registers, and as a visitor when the route runs. `rest_do_request()` cannot send it, so run `npm run verify`. A PHPUnit test of this must register the taxonomy again as its user, as `AGENTS.md` says. | #79 |
| Post meta the plugin stores and reads back: `{taxonomy}_associated_posts`, `get_stored_associations()`, `protect_stored_associations()` | Anyone who can edit the post may have written the value. Store `0`, an ID that does not exist, a string, a trashed post and a post of a type not connected to the taxonomy, then publish: only existing posts of a connected type get the term. `get_post( 0 )` returns the global post. Check the key cannot be edited in the Custom Fields panel. | #88 |
| Keeping a post and its term in step: `Sync\sync_shadow_taxonomies()`, `Sync\delete_term()`, `API\get_term_id()`, `API\get_post_id()` | A post finds its term by title, and `delete_term()` finds it by slug. Try two published posts with the same title, a post titled `Apple` at the slug `fuji-apple`, and an empty title. Move each to draft, private and trash and back to published, then delete it. After each step, each published post has one term, and no other post's term or associations changed. Run `npm run test:php`. | #74, #77, #78 |
| Reading `shadow-terms` support: `API\get_connected_post_types()`, `Taxonomy\register()` | Call `add_post_type_support( 'organization', 'shadow-terms', … )` with `array( 'post' )`, with `'post'`, and with no third argument. Each must connect the types it names, or tell the developer it connected none. A taxonomy on no post types shows no panel and no error. | #84 |
| A check or what it runs on: `.github/workflows/`, `phpcs.xml.dist`, `phpstan.neon.dist`, `phpunit.xml.dist`, `.npmpackagejsonlintrc.json`, `composer.lock`, `tests/bootstrap.php`, `bin/install-wp-tests.sh`, `.wp-env*.json`, `.dev/`, `bin/verify.mjs`, `scripts` in `package.json` or `composer.json`, `.claude/settings.json`, this file, a deleted or skipped test, a new ignore comment | Does it drop a check, narrow what one covers, or make one easier to pass? List the PHP versions, WordPress versions and suites PHPUnit ran on before and after. A synced workflow runs what `happyprime/workflows` says, so read that too. Each line of the check report needs a reason a reviewer accepts. "It was failing" is not one. | #80 |

## Each review round goes on the pull request

Post what a review round checked and what it found as a comment on the pull
request. `.reviews/` is ignored by git, so notes kept there reach nobody else
and are gone with the checkout.

Start the comment with a heading like `## Review round 1`. The pull request's
`review-round` status fails until the owner, a member or a collaborator posts
one.

A hook in `.claude/settings.json` refuses a merge made with Claude Code's
GitHub tools from a checkout that has not posted a round with them. It sees
only those tools: a round posted with `gh pr comment` is not recorded, and
`gh pr merge` is not guarded. The status sees every comment.

## When a bug escapes

A bug report says which check should have caught it. Add one line to the
issue:

```
Should have caught it: phpunit | verify | review | nothing we have
```

Then act on the answer in the pull request that fixes the bug:

- `review`: add a row here, or sharpen the row that should have fired. Name
  the issue in its last column.
- `phpunit` or `verify`: add the test or the `verify` case, and no row. A
  test runs on every pull request. A row runs only when someone remembers it.
- `nothing we have`: say in the issue what kind of check would have caught
  it. When several issues name the same missing check, build it.

## Pruning

A long checklist gets skimmed. Keep it short:

- When a test now does a row's whole check, delete the row. When it does
  part, cut the row down to the rest.
- When a minor version is released, read every row. Delete one whose issues
  are all older than two minor versions, unless someone can name a pull
  request it caught something on since.
- Do not add a row for a bug that has not happened.
