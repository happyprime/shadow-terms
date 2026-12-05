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
	 * A published post with no term gets one. A post whose term was created
	 * before version 1.3.0 is linked to it. Posts that are not published are
	 * skipped. A second run changes nothing.
	 *
	 * Posts are read 100 at a time, in order of ID. When posts with one title
	 * share a term from before 1.3.0, the post with the lowest ID keeps the
	 * term and its associations, and each other post gets a new term.
	 *
	 * ## OPTIONS
	 *
	 * <post-type>
	 * : A post type with Shadow Terms support.
	 *
	 * ## EXAMPLES
	 *
	 *     $ wp shadow-terms sync organization
	 *     Success: 12 created, 3 linked, 40 already linked.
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
			'%d created, %d linked, %d already linked',
			$result['created'],
			$result['linked'],
			$result['already_linked']
		);

		if ( array() !== $result['failed'] ) {
			\WP_CLI::error( sprintf( '%s, %d failed.', $summary, count( $result['failed'] ) ) );
		}

		\WP_CLI::success( "{$summary}." );
	}
}

\WP_CLI::add_command( 'shadow-terms', __NAMESPACE__ . '\CLI_Command' );
