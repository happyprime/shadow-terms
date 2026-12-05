<?php
/**
 * Manage the automated taxonomies created to hold shadow terms.
 *
 * @package shadow-terms
 */

namespace ShadowTerms\Taxonomy;

use ShadowTerms\API;
use ShadowTerms\Sync;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'init', __NAMESPACE__ . '\register', 9999 );
add_action( 'rest_api_init', __NAMESPACE__ . '\register_route' );

/**
 * Register all shadow taxonomies.
 *
 * Registration fires at priority 9999 so that we have the best opportunity to
 * catch all post types with registered support without going overboard. If a
 * post type registers itself after priority 9999, it should manually register
 * its shadow taxonomy with `ShadowTerms\Taxonomy\register_taxonomy()`.
 *
 * @since 1.0.0
 */
function register(): void {
	$post_types = get_post_types_by_support( 'shadow-terms' );

	foreach ( $post_types as $post_type ) {
		register_taxonomy( $post_type );
	}
}

/**
 * Register Shadow Term REST routes.
 *
 * @since 1.0.0
 */
function register_route(): void {
	// Register a REST route used to associate posts with a post's shadow term.
	register_rest_route(
		'shadow-terms/v1',
		'associate',
		array(
			'methods'             => \WP_REST_Server::CREATABLE,
			'callback'            => __NAMESPACE__ . '\handle_rest_associate',
			'permission_callback' => __NAMESPACE__ . '\can_associate_posts',
			'args'                => array(
				'postId'           => array(
					'description' => __( 'The ID of the post whose shadow term is assigned.', 'shadow-terms' ),
					'type'        => 'integer',
					'minimum'     => 1,
					'required'    => true,
				),
				'associatedPostId' => array(
					'description' => __( 'The ID of the post that receives the shadow term.', 'shadow-terms' ),
					'type'        => 'integer',
					'minimum'     => 1,
					'required'    => true,
				),
			),
		)
	);
}

/**
 * Register a single post type's shadow taxonomy.
 *
 * @since 1.0.0
 *
 * @param string $post_type The post type from which a shadow taxonomy should
 *                          be registered.
 */
function register_taxonomy( string $post_type ): void {
	$post_type_object = get_post_type_object( $post_type );

	if ( ! $post_type_object ) {
		return;
	}

	$args = array(
		'label'              => $post_type_object->label,
		'labels'             => $post_type_object->labels,
		'description'        => $post_type_object->description,
		'public'             => false,
		'publicly_queryable' => false,
		'rewrite'            => false,
		'hierarchical'       => true,
		'capabilities'       => array(
			'manage_terms' => 'override_shadow_terms',
			'edit_terms'   => 'override_shadow_terms',
			'delete_terms' => 'override_shadow_terms',
		),
		'show_ui'            => true,
		'show_in_menu'       => false,
		'show_in_nav_menus'  => false,
		'show_in_rest'       => true,
		'show_admin_column'  => true,
	);

	// Shadow terms carry post titles. If a post type is not publicly queryable and
	// not in the REST API, only users who can assign its terms can read them there.
	if ( false === $post_type_object->publicly_queryable && false === $post_type_object->show_in_rest ) {
		$args['rest_controller_class'] = Terms_Controller::class;

		// The editor needs the taxonomy in the REST API. A logged-out request does not.
		if ( ! is_user_logged_in() ) {
			$args['show_in_rest'] = false;
		}
	}

	/**
	 * Filter the arguments used to register a shadow taxonomy.
	 *
	 * @since 1.1.0
	 *
	 * @param array  $args      The arguments used to register the taxonomy.
	 * @param string $post_type The post type this taxonomy is shadowing.
	 */
	$args = apply_filters( 'shadow_terms_register_taxonomy_args', $args, $post_type );

	\register_taxonomy(
		$post_type . '_connect',
		API\get_connected_post_types( $post_type ),
		$args
	);
}

/**
 * Determine whether the current user can associate shadow terms with posts.
 *
 * @since 1.0.0
 *
 * @param \WP_REST_Request<array<string, mixed>>|null $request The request to associate posts.
 * @return bool True if capable. False if not.
 */
function can_associate_posts( ?\WP_REST_Request $request = null ): bool {
	if ( ! current_user_can( 'edit_posts' ) ) {
		return false;
	}

	if ( null === $request ) {
		return true;
	}

	// The associated post's terms change, so the user must be able to edit it.
	if ( ! current_user_can( 'edit_post', absint( $request->get_param( 'associatedPostId' ) ) ) ) {
		return false;
	}

	$post = get_post( absint( $request->get_param( 'postId' ) ) );

	if ( ! $post ) {
		return false;
	}

	// An unpublished post stores the association, so the user must be able to read it.
	return 'publish' === $post->post_status || current_user_can( 'read_post', $post->ID );
}

/**
 * Handle the submission of a post association via REST request.
 *
 * @since 1.0.0
 *
 * @param \WP_REST_Request<array<string, mixed>> $request The request to associate posts.
 * @return \WP_REST_Response|\WP_Error The response data, or an error with an HTTP status.
 */
function handle_rest_associate( \WP_REST_Request $request ) {
	$post_id            = absint( $request->get_param( 'postId' ) );
	$associated_post_id = absint( $request->get_param( 'associatedPostId' ) );
	$taxonomy_slug      = API\get_taxonomy_slug( $post_id );
	$post               = get_post( $post_id );
	$associated_post    = get_post( $associated_post_id );

	// can_associate_posts() refuses a post that does not exist, so
	// `! $post` and `! $associated_post` only narrow the types.
	if ( ! $taxonomy_slug || ! $post ) {
		return new \WP_Error(
			'shadow_terms_no_taxonomy',
			__( 'This post type is not associated with a shadow taxonomy.', 'shadow-terms' ),
			[ 'status' => 400 ]
		);
	}

	if ( ! $associated_post || ! is_object_in_taxonomy( $associated_post->post_type, $taxonomy_slug ) ) {
		return new \WP_Error(
			'shadow_terms_not_connected',
			__( 'The associated post type does not support this shadow taxonomy.', 'shadow-terms' ),
			[ 'status' => 400 ]
		);
	}

	if ( 'publish' !== $post->post_status ) {
		$associated_posts = get_post_meta( $post_id, $taxonomy_slug . '_associated_posts', true );

		if ( ! is_array( $associated_posts ) ) {
			$associated_posts = [];
		}

		$associated_posts = array_map( 'intval', $associated_posts );

		if ( ! in_array( $associated_post_id, $associated_posts, true ) ) {
			$associated_posts[] = $associated_post_id;
			update_post_meta( $post_id, $taxonomy_slug . '_associated_posts', $associated_posts );
		}

		return rest_ensure_response(
			[
				'success' => true,
				'message' => '',
				'posts'   => $associated_posts,
			]
		);
	}

	$term_id = API\get_term_id( $post_id );

	// Recreate a missing term, as the sync does the next time the post is saved.
	if ( 0 === $term_id ) {
		$new_term = Sync\create_term( $post, $taxonomy_slug );

		if ( ! is_wp_error( $new_term ) ) {
			$term_id = $new_term;
		}
	}

	// wp_insert_term() refuses an empty name, so a published post with no title has no term.
	if ( 0 === $term_id ) {
		return new \WP_Error(
			'shadow_terms_no_term',
			__( 'A shadow term for this post could not be resolved.', 'shadow-terms' ),
			[ 'status' => 409 ]
		);
	}

	// Append so the associated post keeps its other terms in this taxonomy.
	$assigned = wp_set_object_terms( $associated_post_id, $term_id, $taxonomy_slug, true );

	// Core skips a term ID that no longer exists and returns an empty list.
	if ( is_wp_error( $assigned ) || array() === $assigned ) {
		return new \WP_Error(
			'shadow_terms_not_assigned',
			__( 'The shadow term could not be assigned to the associated post.', 'shadow-terms' ),
			[ 'status' => 500 ]
		);
	}

	$associated_posts = new \WP_Query(
		[
			'fields'                 => 'ids',
			'post_type'              => $associated_post->post_type,
			'posts_per_page'         => -1,
			'no_found_rows'          => true,
			'update_post_meta_cache' => false,
			'update_term_meta_cache' => false,
			'tax_query'              => [
				[
					'taxonomy' => $taxonomy_slug,
					'field'    => 'term_id',
					'terms'    => [ $term_id ],
				],
			],
			'post_status'            => [ 'publish', 'draft' ],
		]
	);

	return rest_ensure_response(
		[
			'success' => true,
			'message' => '',
			'posts'   => $associated_posts->posts,
		]
	);
}
