<?php
/**
 * Add a WP-CLI command that creates shadow terms for existing posts.
 *
 * @package shadow-terms
 */

namespace ShadowTerms;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Manages shadow terms.
 *
 * @since 1.3.0
 */
class CLI_Command {

	/**
	 * Creates or links the shadow term of each published post of a post type.
	 *
	 * A post with no link takes a term with its title and no link, such as one
	 * created before version 1.3.0, when the term has the post's slug or no
	 * other published post of the type has the title. Otherwise it gets a new
	 * term. So when posts with one title share an old term, the post with the
	 * term's slug keeps the term and its associations.
	 *
	 * A published post with no title and no term is skipped: a term needs a
	 * name. Posts that are not published are not read. A second run changes
	 * nothing. The command exits 1 when the post type has no shadow taxonomy
	 * or a term could not be created.
	 *
	 * ## OPTIONS
	 *
	 * <post-type>
	 * : A post type with Shadow Terms support.
	 *
	 * ## EXAMPLES
	 *
	 *     $ wp shadow-terms sync organization
	 *     Success: 12 created, 3 linked, 40 already linked, 1 skipped with no title.
	 *
	 * @since 1.3.0
	 *
	 * @param string[] $args The positional arguments.
	 */
	public function sync( array $args ): void {
		$result = Sync\sync_post_type( $args[0] );

		if ( is_wp_error( $result ) ) {
			\WP_CLI::error( $result );
		}

		foreach ( $result['failed'] as $post_id => $message ) {
			\WP_CLI::warning( "Post {$post_id}: {$message}" );
		}

		$summary = sprintf(
			'%d created, %d linked, %d already linked, %d skipped with no title',
			$result['created'],
			$result['linked'],
			$result['already_linked'],
			$result['untitled']
		);

		if ( array() !== $result['failed'] ) {
			\WP_CLI::error( sprintf( '%s, %d failed.', $summary, count( $result['failed'] ) ) );
		}

		\WP_CLI::success( "{$summary}." );
	}
}

\WP_CLI::add_command( 'shadow-terms', __NAMESPACE__ . '\CLI_Command' );
