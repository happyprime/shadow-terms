<?php
/**
 * Manage the synchronization of shadow terms and posts.
 *
 * @package shadow-terms
 */

namespace ShadowTerms\Sync;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'wp_after_insert_post', __NAMESPACE__ . '\sync_shadow_taxonomies', 10, 4 );
add_action( 'deleted_post', __NAMESPACE__ . '\delete_term', 10, 2 );
add_filter( 'is_protected_meta', __NAMESPACE__ . '\protect_stored_associations', 10, 3 );

/**
 * Protects the post meta that stores a post's associations while it is unpublished.
 *
 * A protected key cannot be changed in the Custom Fields panel or through XML-RPC.
 *
 * @since 1.3.0
 *
 * @param bool   $is_protected Whether the meta key is protected.
 * @param string $meta_key     The meta key.
 * @param string $meta_type    The type of object the meta belongs to.
 * @return bool Whether the meta key is protected.
 */
function protect_stored_associations( $is_protected, $meta_key, $meta_type ) {
	$suffix = '_connect_associated_posts';

	if ( 'post' === $meta_type && substr( $meta_key, -strlen( $suffix ) ) === $suffix ) {
		return true;
	}

	return $is_protected;
}

/**
 * Retrieves the stored associations of a post that can still take its shadow term.
 *
 * @since 1.3.0
 *
 * @param int    $post_id  The ID of the post the shadow term belongs to.
 * @param string $taxonomy The shadow taxonomy.
 * @return int[] The IDs of existing posts with a post type connected to the taxonomy.
 */
function get_stored_associations( int $post_id, string $taxonomy ): array {
	$stored   = (array) get_post_meta( $post_id, "{$taxonomy}_associated_posts", true );
	$post_ids = array();

	foreach ( $stored as $stored_id ) {
		$stored_id = is_numeric( $stored_id ) ? absint( $stored_id ) : 0;

		// get_post( 0 ) returns the global post.
		$associated_post = $stored_id ? get_post( $stored_id ) : null;

		if ( $associated_post && is_object_in_taxonomy( $associated_post->post_type, $taxonomy ) ) {
			$post_ids[] = $associated_post->ID;
		}
	}

	return $post_ids;
}

/**
 * Associate terms from registered "shadow" taxonomies with the titles of
 * published posts with support for those taxonomies.
 *
 * @since 1.0.0
 *
 * @param int           $post_id     The post ID.
 * @param \WP_Post      $post_after  The post object after the update.
 * @param bool          $update      Whether this is an update of an existing post.
 * @param null|\WP_Post $post_before The post object before the update.
 */
function sync_shadow_taxonomies( int $post_id, \WP_Post $post_after, bool $update, $post_before ): void {
	// The post before object may be null for new posts, so juggle that
	// possibility to capture status and title before doing anything else.
	$status_before = null === $post_before ? '' : $post_before->post_status;
	$status_after  = $post_after->post_status;
	$title_before  = null === $post_before ? '' : $post_before->post_title;
	$title_after   = $post_after->post_title;
	$slug_before   = null === $post_before ? '' : $post_before->post_name;
	$slug_after    = $post_after->post_name;

	// One version of the post must be published for us to make a change.
	if ( ! in_array( 'publish', array( $status_before, $status_after ), true ) ) {
		return;
	}

	if ( ! post_type_supports( $post_after->post_type, 'shadow-terms' ) ) {
		return;
	}

	// Assume any taxonomy with a `_connect` suffix is a shadow taxonomy.
	$taxonomy = "{$post_after->post_type}_connect";

	// Bail if this post type's shadow taxonomy has not been registered.
	if ( ! taxonomy_exists( $taxonomy ) ) {
		return;
	}

	// Collect any existing terms associated with the post's title(s).
	$term_before = '' === $title_before ? false : get_term_by( 'name', $title_before, $taxonomy );
	$term_after  = '' === $title_after ? false : get_term_by( 'name', $title_after, $taxonomy );

	// If a post transitioned from not-published to published, associate a term with the new title.
	if ( 'publish' !== $status_before && 'publish' === $status_after && false === $term_after ) {
		// Determine if any previous connections can be restored.
		$existing_associations = get_stored_associations( $post_id, $taxonomy );

		$new_term = wp_insert_term( $title_after, $taxonomy );

		if ( is_wp_error( $new_term ) ) {
			return;
		}

		foreach ( $existing_associations as $association ) {
			// Append so the associated post keeps its other terms in this taxonomy.
			wp_set_object_terms( $association, $new_term['term_id'], $taxonomy, true );
		}

		return;
	}

	$changed = $title_before !== $title_after || $slug_before !== $slug_after;

	// If a post is to remain published, but the title or slug has changed, update the term.
	if ( $term_before && 'publish' === $post_after->post_status && $changed ) {
		wp_update_term(
			$term_before->term_id,
			$taxonomy,
			array(
				'name' => $title_after,
				'slug' => $slug_after,
			)
		);

		return;
	}

	// If a post is already published and not undergoing a status change, but does not
	// have an associated term, create one.
	if ( 'publish' === $status_before && 'publish' === $status_after && false === $term_after ) {
		// In the very unlikely condition that a term _was_ associated, but now is
		// lost to the ether, attempt to restore previous post associations.
		$existing_associations = get_stored_associations( $post_id, $taxonomy );

		$new_term = wp_insert_term( $title_after, $taxonomy );

		if ( is_wp_error( $new_term ) ) {
			return;
		}

		foreach ( $existing_associations as $association ) {
			// Append so the associated post keeps its other terms in this taxonomy.
			wp_set_object_terms( $association, $new_term['term_id'], $taxonomy, true );
		}

		return;
	}

	// If the post transitioned from published to not published, remove the associated term.
	if ( 'publish' !== $status_after && $term_before ) {
		$associated_posts = get_objects_in_term( $term_before->term_id, $taxonomy );

		update_post_meta( $post_id, "{$taxonomy}_associated_posts", $associated_posts );
		wp_delete_term( $term_before->term_id, $taxonomy );

		return;
	}
}

/**
 * Delete a post's shadow term when the post is deleted.
 *
 * @since 1.0.0
 *
 * @param int      $post_id The post ID.
 * @param \WP_Post $post    The post object.
 */
function delete_term( $post_id, \WP_Post $post ): void {
	if ( ! post_type_supports( $post->post_type, 'shadow-terms' ) ) {
		return;
	}

	$taxonomy = "{$post->post_type}_connect";

	// Bail if this post type's shadow taxonomy has not been registered.
	if ( ! taxonomy_exists( $taxonomy ) ) {
		return;
	}

	$term = get_term_by( 'slug', $post->post_name, $taxonomy );

	if ( $term ) {
		wp_delete_term( $term->term_id, $taxonomy );
	}
}
