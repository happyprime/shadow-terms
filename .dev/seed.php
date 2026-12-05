<?php
/**
 * Seeds demo content and users for local Shadow Terms testing.
 *
 * Run with `npm run env:seed`. Safe to run more than once: posts are matched
 * by title, users by login, and each is only created when missing.
 *
 * @package shadow-terms
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Returns the ID of a post with a title, creating the post if it does not exist.
 *
 * @param string $post_type The post type.
 * @param string $title     The post title.
 * @param string $content   The post content.
 * @param string $status    The post status for a new post.
 * @return int The post ID, or 0 on failure.
 */
function shadow_terms_seed_post( string $post_type, string $title, string $content, string $status = 'publish' ): int {
	$existing = get_posts(
		array(
			'post_type'      => $post_type,
			'post_status'    => 'any',
			'title'          => $title,
			'posts_per_page' => 1,
			'fields'         => 'ids',
		)
	);

	if ( $existing ) {
		return (int) $existing[0];
	}

	$post_id = wp_insert_post(
		wp_slash(
			array(
				'post_type'    => $post_type,
				'post_title'   => $title,
				'post_content' => $content,
				'post_status'  => $status,
				'post_author'  => 1,
			)
		)
	);

	return is_wp_error( $post_id ) ? 0 : (int) $post_id;
}

/**
 * Wraps text in a paragraph block.
 *
 * @param string $text The paragraph text.
 * @return string Block markup.
 */
function shadow_terms_seed_paragraph( string $text ): string {
	return "<!-- wp:paragraph -->\n<p>" . esc_html( $text ) . "</p>\n<!-- /wp:paragraph -->";
}

/**
 * Associates a post with organizations through the plugin's REST endpoint.
 *
 * The endpoint stores the association on a draft organization, so it is
 * restored when that organization is published.
 *
 * @param int   $post_id          The post or person ID.
 * @param int[] $organization_ids The organization IDs.
 */
function shadow_terms_seed_associate( int $post_id, array $organization_ids ): void {
	foreach ( $organization_ids as $organization_id ) {
		$request = new WP_REST_Request( 'POST', '/shadow-terms/v1/associate' );
		$request->set_param( 'postId', $organization_id );
		$request->set_param( 'associatedPostId', $post_id );

		$response = rest_do_request( $request );

		if ( $response->is_error() ) {
			WP_CLI::warning( "Associating {$post_id} with {$organization_id} failed." );
		}
	}
}

/**
 * Creates a user with a role, unless one with the login exists.
 *
 * @param string $login The login, which is also the role.
 */
function shadow_terms_seed_user( string $login ): void {
	if ( get_user_by( 'login', $login ) ) {
		return;
	}

	$user_id = wp_insert_user(
		array(
			'user_login' => $login,
			'user_pass'  => 'password',
			'user_email' => "{$login}@example.org",
			'role'       => $login,
		)
	);

	if ( is_wp_error( $user_id ) ) {
		WP_CLI::warning( "Creating the {$login} user failed." );
	}
}

/**
 * Gives a user the application password that `npm run verify` signs in with.
 *
 * Core generates application passwords at random. The filter makes this one
 * known. It is for this local site only.
 *
 * @param int $user_id The user ID.
 */
function shadow_terms_seed_application_password( int $user_id ): void {
	if ( WP_Application_Passwords::application_name_exists_for_user( $user_id, 'verify' ) ) {
		return;
	}

	$known = static function (): string {
		return 'LocalOnlyVerifyPassword';
	};

	add_filter( 'random_password', $known );
	$created = WP_Application_Passwords::create_new_application_password( $user_id, array( 'name' => 'verify' ) );
	remove_filter( 'random_password', $known );

	if ( is_wp_error( $created ) ) {
		WP_CLI::warning( "Creating an application password for user {$user_id} failed." );
	}
}

wp_set_current_user( 1 );

// Log in as each with the password `password`. The admin user comes from wp-env.
foreach ( array( 'subscriber', 'contributor', 'author', 'editor' ) as $shadow_terms_role ) {
	shadow_terms_seed_user( $shadow_terms_role );
}

foreach ( array( 'admin', 'subscriber', 'contributor', 'author', 'editor' ) as $shadow_terms_login ) {
	$shadow_terms_user = get_user_by( 'login', $shadow_terms_login );

	if ( $shadow_terms_user ) {
		shadow_terms_seed_application_password( $shadow_terms_user->ID );
	}
}

switch_theme( 'twentytwentyfive' );
update_option( 'permalink_structure', '/%postname%/' );
flush_rewrite_rules( false );

$shadow_terms_orgs = array(
	'acme'     => shadow_terms_seed_post( 'organization', 'Acme Corporation', shadow_terms_seed_paragraph( 'Acme makes everything. Its shadow term is created when this post is published.' ) ),
	'globex'   => shadow_terms_seed_post( 'organization', 'Globex', shadow_terms_seed_paragraph( 'Globex is a published organization with several associated posts and people.' ) ),
	'initech'  => shadow_terms_seed_post( 'organization', 'Initech', shadow_terms_seed_paragraph( 'Initech is a published organization with one associated post.' ) ),
	'umbrella' => shadow_terms_seed_post( 'organization', 'Umbrella Labs', shadow_terms_seed_paragraph( 'Umbrella Labs starts as a draft with no shadow term. Publish it to create the term and restore the posts already associated with it.' ), 'draft' ),
);

$shadow_terms_people = array(
	'ada'   => shadow_terms_seed_post( 'person', 'Ada Lovelace', shadow_terms_seed_paragraph( 'Associated with Acme Corporation.' ) ),
	'grace' => shadow_terms_seed_post( 'person', 'Grace Hopper', shadow_terms_seed_paragraph( 'Associated with Acme Corporation and Globex.' ) ),
	'alan'  => shadow_terms_seed_post( 'person', 'Alan Turing', shadow_terms_seed_paragraph( 'Not associated with any organization.' ) ),
);

// Contacts are not public. Their shadow terms are in the REST API only for users who can assign them.
shadow_terms_seed_post( 'contact', 'Jane Doe', '' );

$shadow_terms_posts = array(
	'office'      => shadow_terms_seed_post( 'post', 'Acme opens a new office', shadow_terms_seed_paragraph( 'Associated with Acme Corporation.' ) ),
	'partnership' => shadow_terms_seed_post( 'post', 'Globex and Initech announce a partnership', shadow_terms_seed_paragraph( 'Associated with Globex and Initech.' ) ),
	'roundup'     => shadow_terms_seed_post( 'post', 'Quarterly roundup', shadow_terms_seed_paragraph( 'Associated with Acme Corporation, Globex, and the draft Umbrella Labs.' ) ),
);

shadow_terms_seed_associate( $shadow_terms_people['ada'], array( $shadow_terms_orgs['acme'] ) );
shadow_terms_seed_associate( $shadow_terms_people['grace'], array( $shadow_terms_orgs['acme'], $shadow_terms_orgs['globex'] ) );
shadow_terms_seed_associate( $shadow_terms_posts['office'], array( $shadow_terms_orgs['acme'] ) );
shadow_terms_seed_associate( $shadow_terms_posts['partnership'], array( $shadow_terms_orgs['globex'], $shadow_terms_orgs['initech'] ) );
shadow_terms_seed_associate( $shadow_terms_posts['roundup'], array( $shadow_terms_orgs['acme'], $shadow_terms_orgs['globex'], $shadow_terms_orgs['umbrella'] ) );

WP_CLI::success( 'Seeded users, organizations, people, contacts, and posts. Visit ' . get_permalink( $shadow_terms_orgs['acme'] ) );
