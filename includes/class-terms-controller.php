<?php
/**
 * Limit who can read the terms of a shadow taxonomy in the REST API.
 *
 * @package shadow-terms
 */

namespace ShadowTerms\Taxonomy;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Serves the terms of a shadow taxonomy to users who can assign them.
 *
 * Core lets any request read the terms of a taxonomy that is in the REST API.
 * Shadow terms carry post titles, so that is too much for a post type that is
 * not public.
 *
 * @since 1.3.0
 */
class Terms_Controller extends \WP_REST_Terms_Controller {

	/**
	 * Checks if a request has access to read terms in the taxonomy.
	 *
	 * @since 1.3.0
	 *
	 * @param \WP_REST_Request<array<string, mixed>> $request Full details about the request.
	 * @return bool|\WP_Error True if the request has read access, otherwise false or WP_Error object.
	 */
	public function get_items_permissions_check( $request ) {
		$can_read = $this->can_read_shadow_terms();

		return is_wp_error( $can_read ) ? $can_read : parent::get_items_permissions_check( $request );
	}

	/**
	 * Checks if a request has access to read a term in the taxonomy.
	 *
	 * The capability is checked before the term is loaded. A request without
	 * the capability cannot tell if a term exists.
	 *
	 * @since 1.3.0
	 *
	 * @param \WP_REST_Request<array<string, mixed>> $request Full details about the request.
	 * @return true|\WP_Error True if the request has read access, otherwise WP_Error object.
	 */
	public function get_item_permissions_check( $request ) {
		$can_read = $this->can_read_shadow_terms();

		return is_wp_error( $can_read ) ? $can_read : parent::get_item_permissions_check( $request );
	}

	/**
	 * Checks if the current user can assign terms in the taxonomy.
	 *
	 * @since 1.3.0
	 *
	 * @return true|\WP_Error True if the user can assign terms, otherwise WP_Error object.
	 */
	private function can_read_shadow_terms() {
		$taxonomy = get_taxonomy( $this->taxonomy );

		if ( $taxonomy && current_user_can( $taxonomy->cap->assign_terms ) ) {
			return true;
		}

		return new \WP_Error(
			'rest_forbidden',
			__( 'Sorry, you are not allowed to view terms in this taxonomy.', 'shadow-terms' ),
			array( 'status' => rest_authorization_required_code() )
		);
	}
}
