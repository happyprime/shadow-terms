<?php
/**
 * Manage the synchronization of shadow terms and posts.
 *
 * @package shadow-terms
 */

namespace ShadowTerms\Sync;

use ShadowTerms\API;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'wp_after_insert_post', __NAMESPACE__ . '\sync_shadow_taxonomies', 10, 4 );

// Core deletes a post's meta, and the link to its term with it, before `delete_post` fires.
add_action( 'before_delete_post', __NAMESPACE__ . '\delete_term', 10, 2 );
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
 * Stores the link between a post and its shadow term.
 *
 * @since 1.3.0
 *
 * @param int $post_id The post ID.
 * @param int $term_id The term ID.
 */
function link_term( int $post_id, int $term_id ): void {
	update_post_meta( $post_id, '_shadow_terms_term_id', $term_id );
	update_term_meta( $term_id, '_shadow_terms_post_id', $post_id );
}

/**
 * Checks whether a post and a term each store the other's ID.
 *
 * A plugin that copies a post copies its post meta, so the post's half of
 * the link alone can name another post's term.
 *
 * @since 1.3.0
 *
 * @param int $post_id The post ID.
 * @param int $term_id The term ID.
 * @return bool True if both halves of the link agree.
 */
function is_linked( int $post_id, int $term_id ): bool {
	return absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) ) === $term_id
		&& absint( get_term_meta( $term_id, '_shadow_terms_post_id', true ) ) === $post_id;
}

/**
 * Creates a post's shadow term and links it to the post.
 *
 * @since 1.3.0
 *
 * @param \WP_Post $post     The post.
 * @param string   $taxonomy The shadow taxonomy.
 * @return int|\WP_Error The term ID, or the error from wp_insert_term().
 */
function create_term( \WP_Post $post, string $taxonomy ) {
	// Core refuses a second term with one name unless it gets a slug that no term has.
	$slug = wp_unique_term_slug(
		$post->post_name,
		(object) array(
			'taxonomy' => $taxonomy,
			'parent'   => 0,
		)
	);

	$term = wp_insert_term( $post->post_title, $taxonomy, array( 'slug' => $slug ) );

	if ( is_wp_error( $term ) ) {
		return $term;
	}

	link_term( $post->ID, (int) $term['term_id'] );

	return (int) $term['term_id'];
}

/**
 * Checks whether a published post of a post's type, other than the post, has a title.
 *
 * @since 1.3.0
 *
 * @param \WP_Post $post  The post.
 * @param string   $title The title.
 * @return bool True if another published post of the type has the title.
 */
function title_is_shared( \WP_Post $post, string $title ): bool {
	$query = new \WP_Query(
		array(
			'post_type'              => $post->post_type,
			'post_status'            => 'publish',
			'title'                  => $title,
			'fields'                 => 'ids',
			// One of the two can be the post itself.
			'posts_per_page'         => 2,
			'no_found_rows'          => true,
			'update_post_meta_cache' => false,
			'update_post_term_cache' => false,
		)
	);

	foreach ( is_array( $query->posts ) ? $query->posts : array() as $found_id ) {
		if ( is_numeric( $found_id ) && (int) $found_id !== $post->ID ) {
			return true;
		}
	}

	return false;
}

/**
 * Finds the ID of a post's shadow term.
 *
 * A link counts only when both halves agree. With no link, a version's title
 * can find a term with that name and no owner, such as one created before
 * 1.3.0. The term must have the slug of a version, or no other published
 * post of the type may have the title.
 *
 * @since 1.3.0
 *
 * @param int        $post_id  The post ID.
 * @param string     $taxonomy The shadow taxonomy.
 * @param \WP_Post[] $versions Versions of the post that is published or being published, in the order to try their titles. Empty to find only a linked term.
 * @return int The term ID. 0 if the post has no term.
 */
function find_term_id( int $post_id, string $taxonomy, array $versions ): int {
	$term_id = absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) );

	if ( $term_id && is_linked( $post_id, $term_id ) && get_term( $term_id, $taxonomy ) instanceof \WP_Term ) {
		return $term_id;
	}

	$slugs = wp_list_pluck( $versions, 'post_name' );
	$tried = array();

	foreach ( $versions as $version ) {
		if ( '' === $version->post_title || in_array( $version->post_title, $tried, true ) ) {
			continue;
		}

		$tried[] = $version->post_title;

		$terms = get_terms(
			array(
				'taxonomy'   => $taxonomy,
				'name'       => $version->post_title,
				'hide_empty' => false,
				'orderby'    => 'term_id',
			)
		);

		$unowned = array();

		foreach ( is_array( $terms ) ? $terms : array() as $term ) {
			$owner_id = absint( get_term_meta( $term->term_id, '_shadow_terms_post_id', true ) );

			if ( $owner_id && is_linked( $owner_id, $term->term_id ) ) {
				continue;
			}

			if ( in_array( $term->slug, $slugs, true ) ) {
				return $term->term_id;
			}

			$unowned[] = $term->term_id;
		}

		if ( array() !== $unowned && ! title_is_shared( $version, $version->post_title ) ) {
			return $unowned[0];
		}
	}

	return 0;
}

/**
 * Checks whether a post that stops being published may delete the shadow term found for it.
 *
 * A term with no link may be the term of another published post with its
 * name. That post keeps it.
 *
 * @since 1.3.0
 *
 * @param \WP_Post $post    The post.
 * @param int      $term_id The term ID.
 * @return bool True if the term may be deleted.
 */
function may_delete_term( \WP_Post $post, int $term_id ): bool {
	// A term stores only the post that created or adopted it. A plugin that copies a post can overwrite the post's half.
	if ( absint( get_term_meta( $term_id, '_shadow_terms_post_id', true ) ) === $post->ID ) {
		return true;
	}

	$term = get_term( $term_id );

	return $term instanceof \WP_Term && ! title_is_shared( $post, $term->name );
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

	// If the post transitioned from published to not published, remove its term.
	if ( 'publish' !== $status_after ) {
		$term_id = find_term_id( $post_id, $taxonomy, null === $post_before ? array() : array( $post_before ) );

		if ( $term_id && may_delete_term( $post_after, $term_id ) ) {
			update_post_meta( $post_id, "{$taxonomy}_associated_posts", get_objects_in_term( $term_id, $taxonomy ) );
			wp_delete_term( $term_id, $taxonomy );
		}

		return;
	}

	// The title before the save finds the term of a post renamed in this save.
	// The title after it finds a term kept while the title was empty.
	$term_id = find_term_id( $post_id, $taxonomy, null === $post_before ? array( $post_after ) : array( $post_before, $post_after ) );

	// If a published post has no term, create one and restore its stored associations.
	if ( 0 === $term_id ) {
		$existing_associations = get_stored_associations( $post_id, $taxonomy );

		$term_id = create_term( $post_after, $taxonomy );

		if ( is_wp_error( $term_id ) ) {
			return;
		}

		foreach ( $existing_associations as $association ) {
			// Append so the associated post keeps its other terms in this taxonomy.
			wp_set_object_terms( $association, $term_id, $taxonomy, true );
		}

		return;
	}

	// Link a term found by its name: one from before 1.3.0, or one that lost its half of the link.
	if ( ! is_linked( $post_id, $term_id ) ) {
		link_term( $post_id, $term_id );
	}

	if ( $title_before === $title_after && $slug_before === $slug_after ) {
		return;
	}

	$term_args = array( 'slug' => $slug_after );

	// A term must have a name, so an empty title keeps the one it has.
	if ( '' !== $title_after ) {
		$term_args['name'] = $title_after;
	}

	$updated = wp_update_term( $term_id, $taxonomy, $term_args );

	// Core changes nothing when another term holds the slug. The name still follows the title.
	if ( is_wp_error( $updated ) && isset( $term_args['name'] ) ) {
		wp_update_term( $term_id, $taxonomy, array( 'name' => $term_args['name'] ) );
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

	$term_id = API\get_term_id( $post->ID );

	if ( 0 !== $term_id && may_delete_term( $post, $term_id ) ) {
		wp_delete_term( $term_id, "{$post->post_type}_connect" );
	}
}

/**
 * Creates or links the shadow term of each published post of a post type.
 *
 * A term with no link goes to the post with its slug, or else to the only
 * published post with its name, as on a save. So of two posts that share a
 * term from before 1.3.0, the one with the term's slug keeps it, and the
 * other gets a new term. A post with no title and no term is skipped: a term
 * needs a name. Posts are read in batches, in order of ID, so a run is
 * repeatable.
 *
 * @since 1.3.0
 *
 * @param string $post_type  The post type.
 * @param int    $batch_size The number of posts to read at once.
 * @return array{created: int, linked: int, already_linked: int, untitled: int, failed: array<int, string>}|\WP_Error The number of posts with each result and the error message for each post ID that failed, or an error if the post type has no shadow taxonomy.
 */
function sync_post_type( string $post_type, int $batch_size = 100 ) {
	if ( ! post_type_exists( $post_type ) ) {
		return new \WP_Error(
			'shadow_terms_unknown_post_type',
			/* translators: %s: Post type name. */
			sprintf( __( 'The %s post type does not exist.', 'shadow-terms' ), $post_type )
		);
	}

	if ( ! post_type_supports( $post_type, 'shadow-terms' ) ) {
		return new \WP_Error(
			'shadow_terms_unsupported_post_type',
			/* translators: %s: Post type name. */
			sprintf( __( 'The %s post type does not support Shadow Terms.', 'shadow-terms' ), $post_type )
		);
	}

	$taxonomy = "{$post_type}_connect";

	if ( ! taxonomy_exists( $taxonomy ) ) {
		return new \WP_Error(
			'shadow_terms_unregistered_taxonomy',
			/* translators: %s: Taxonomy name. */
			sprintf( __( 'The %s taxonomy is not registered.', 'shadow-terms' ), $taxonomy )
		);
	}

	$result = array(
		'created'        => 0,
		'linked'         => 0,
		'already_linked' => 0,
		'untitled'       => 0,
		'failed'         => array(),
	);

	$page = 1;

	do {
		$posts = get_posts(
			array(
				'post_type'              => $post_type,
				'post_status'            => 'publish',
				'orderby'                => 'ID',
				'order'                  => 'ASC',
				'posts_per_page'         => $batch_size,
				'paged'                  => $page,
				'update_post_term_cache' => false,
			)
		);
		$read  = count( $posts );

		foreach ( $posts as $post ) {
			$term_id = find_term_id( $post->ID, $taxonomy, array( $post ) );

			if ( $term_id && is_linked( $post->ID, $term_id ) ) {
				++$result['already_linked'];
				continue;
			}

			if ( $term_id ) {
				link_term( $post->ID, $term_id );
				++$result['linked'];
				continue;
			}

			// wp_insert_term() refuses a name of only spaces too.
			if ( '' === trim( $post->post_title ) ) {
				++$result['untitled'];
				continue;
			}

			$associations = get_stored_associations( $post->ID, $taxonomy );
			$term_id      = create_term( $post, $taxonomy );

			if ( is_wp_error( $term_id ) ) {
				$result['failed'][ $post->ID ] = $term_id->get_error_message();
				continue;
			}

			foreach ( $associations as $association ) {
				// Append so the associated post keeps its other terms in this taxonomy.
				wp_set_object_terms( $association, $term_id, $taxonomy, true );
			}

			++$result['created'];
		}

		// The runtime cache keeps every post read. Core can empty it from 6.1.
		if ( function_exists( 'wp_cache_supports' ) && wp_cache_supports( 'flush_runtime' ) ) {
			wp_cache_flush_runtime();
		}

		++$page;
	} while ( $read === $batch_size );

	return $result;
}
