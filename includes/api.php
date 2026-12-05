<?php
/**
 * Provide functions for interacting with shadow terms.
 *
 * @package shadow-terms
 */

namespace ShadowTerms\API;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Retrieve a post's shadow taxonomy slug.
 *
 * @since 1.0.0
 *
 * @param int $post_id The ID of the post.
 * @return string The shadow taxonomy slug. Empty if not found.
 */
function get_taxonomy_slug( int $post_id ): string {
	$post = get_post( $post_id );

	if ( ! $post ) {
		return '';
	}

	$taxonomy = $post->post_type . '_connect';

	if ( ! taxonomy_exists( $taxonomy ) ) {
		return '';
	}

	return $taxonomy;
}

/**
 * Retrieve a post's shadow term ID.
 *
 * @since 1.0.0
 *
 * @param int $post_id The post ID.
 * @return int The term ID. 0 if not available.
 */
function get_term_id( int $post_id ): int {
	$post = get_post( $post_id );

	if ( ! $post ) {
		return 0;
	}

	$taxonomy = get_taxonomy_slug( $post_id );

	if ( '' === $taxonomy ) {
		return 0;
	}

	// Only a published post can take a term by its title, so a draft never reaches another post's term.
	$versions = 'publish' === $post->post_status ? array( $post ) : array();

	return \ShadowTerms\Sync\find_term_id( $post->ID, $taxonomy, $versions );
}

/**
 * Retrieve a shadow term's associated post ID.
 *
 * @since 1.0.0
 *
 * @param int $term_id The shadow term ID.
 * @return int The post ID. 0 if not found.
 */
function get_post_id( int $term_id ): int {
	$term = get_term( $term_id );

	if ( ! $term || is_wp_error( $term ) ) {
		return 0;
	}

	$post_type = str_replace( '_connect', '', $term->taxonomy );

	// If `_connect` was not part of the taxonomy or the taxonomy is
	// not registered, there will be no associated post.
	if ( $post_type === $term->taxonomy || ! post_type_exists( $post_type ) ) {
		return 0;
	}

	$owner_id = absint( get_term_meta( $term->term_id, '_shadow_terms_post_id', true ) );

	// The post must link back. An imported term can name a post ID from another site.
	if ( $owner_id && \ShadowTerms\Sync\is_linked( $owner_id, $term->term_id ) ) {
		return $owner_id;
	}

	// A term with no link, such as one created before 1.3.0, has only its name. The oldest post with the name is returned.
	$query = new \WP_Query(
		[
			'post_type'              => $post_type,
			'title'                  => $term->name,
			'fields'                 => 'ids',
			'posts_per_page'         => 1,
			'orderby'                => [
				'date' => 'ASC',
				'ID'   => 'ASC',
			],
			'no_found_rows'          => true,
			'update_post_meta_cache' => false,
			'update_term_meta_cache' => false,
		]
	);

	$post_ids = is_array( $query->posts ) ? $query->posts : [];
	$post_id  = reset( $post_ids );

	return is_numeric( $post_id ) ? (int) $post_id : 0;
}

/**
 * Retrieve a list of post types that a shadow taxonomy supports.
 *
 * Support that names no post types gives a `_doing_it_wrong()` notice, once
 * for each post type.
 *
 * @since 1.0.0
 *
 * @param string $post_type The post type connected with the shadow taxonomy.
 * @return string[] A list of post types that support assignment of terms in
 *               the shadow taxonomy.
 */
function get_connected_post_types( string $post_type ): array {
	static $warned = array();

	$supports = get_all_post_type_supports( $post_type );

	if ( ! isset( $supports['shadow-terms'] ) ) {
		return array();
	}

	// Core stores `true` with no names, `array( array( ... ) )` for an array, and `array( ... )` for separate names.
	$args       = is_array( $supports['shadow-terms'] ) ? $supports['shadow-terms'] : array();
	$names      = isset( $args[0] ) && is_array( $args[0] ) ? $args[0] : $args;
	$post_types = array_values( array_filter( $names, 'is_string' ) );

	if ( array() === $post_types && ! isset( $warned[ $post_type ] ) ) {
		$warned[ $post_type ] = true;

		_doing_it_wrong(
			'add_post_type_support()',
			sprintf(
				/* translators: 1: Post type name. 2: Feature name. */
				esc_html__( 'The %1$s post type supports %2$s with no post types to connect, so no editor shows its terms. Name the post types to connect after %2$s.', 'shadow-terms' ),
				'<code>' . esc_html( $post_type ) . '</code>',
				'<code>shadow-terms</code>'
			),
			'1.3.0'
		);
	}

	return $post_types;
}
