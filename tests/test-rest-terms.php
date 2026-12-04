<?php
/**
 * Class TestRestTerms
 *
 * Tests who can read shadow terms in the REST API.
 *
 * @package shadow-terms
 */

/**
 * Test who can read the shadow terms of a post type that is not public.
 */
class TestRestTerms extends WP_UnitTestCase {

	/**
	 * Registers a post type that is not public and its shadow taxonomy.
	 */
	public function set_up(): void {
		parent::set_up();

		register_post_type(
			'private-example',
			array(
				'label'    => 'Private Example',
				'public'   => false,
				'supports' => array( 'title' ),
			)
		);

		add_post_type_support( 'private-example', 'shadow-terms', array( 'post' ) );

		\ShadowTerms\Taxonomy\register_taxonomy( 'private-example' );
	}

	/**
	 * Removes the post type, its shadow taxonomy, and the REST server.
	 */
	public function tear_down(): void {
		global $wp_rest_server;
		$wp_rest_server = null;

		unregister_taxonomy( 'private-example_connect' );
		unregister_post_type( 'private-example' );

		parent::tear_down();
	}

	/**
	 * Registers the shadow taxonomy and the REST routes as a user.
	 *
	 * The taxonomy's place in the REST API depends on who is logged in when it registers.
	 *
	 * @param int $user_id The user ID. 0 for a logged-out request.
	 */
	private function start_rest_as( int $user_id ): void {
		wp_set_current_user( $user_id );

		\ShadowTerms\Taxonomy\register_taxonomy( 'private-example' );

		global $wp_rest_server;
		$wp_rest_server = new WP_REST_Server();
		do_action( 'rest_api_init' );
	}

	/**
	 * Dispatches a GET request to a REST route.
	 *
	 * @param string $route The route.
	 * @return WP_REST_Response The response.
	 */
	private function rest_get( string $route ): WP_REST_Response {
		return rest_do_request( new WP_REST_Request( 'GET', $route ) );
	}

	/**
	 * Creates a user with a role and returns the ID.
	 *
	 * @param string $role The user's role.
	 * @return int The user ID.
	 */
	private function create_user( string $role ): int {
		$user_id = $this->factory()->user->create( array( 'role' => $role ) );

		if ( is_wp_error( $user_id ) ) {
			$this->fail( "Failed to create {$role} user." );
		}

		return $user_id;
	}

	/**
	 * Publishes a post and returns the ID of its shadow term.
	 *
	 * @param string $post_type  The post type.
	 * @param string $post_title The post title.
	 * @return int The term ID.
	 */
	private function create_term( string $post_type, string $post_title ): int {
		$post_id = $this->factory()->post->create(
			array(
				'post_type'   => $post_type,
				'post_title'  => $post_title,
				'post_status' => 'publish',
			)
		);

		if ( is_wp_error( $post_id ) ) {
			$this->fail( "Failed to create {$post_title} post." );
		}

		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		if ( 0 === $term_id ) {
			$this->fail( "Expected a shadow term for {$post_title}." );
		}

		return $term_id;
	}

	/**
	 * A user who cannot assign terms cannot read the shadow terms of a post type that is not public.
	 */
	public function test_subscriber_cannot_read_private_terms(): void {
		$term_id = $this->create_term( 'private-example', 'Jane Doe' );

		$this->start_rest_as( $this->create_user( 'subscriber' ) );

		$this->assertSame( 403, $this->rest_get( '/wp/v2/private-example_connect' )->get_status() );
		$this->assertSame( 403, $this->rest_get( "/wp/v2/private-example_connect/{$term_id}" )->get_status() );
	}

	/**
	 * A user who can assign terms can read them, as the editor's taxonomy panel does.
	 */
	public function test_author_can_read_private_terms(): void {
		$term_id = $this->create_term( 'private-example', 'Jane Doe' );

		$this->start_rest_as( $this->create_user( 'author' ) );

		$list = $this->rest_get( '/wp/v2/private-example_connect' );

		$this->assertSame( 200, $list->get_status() );
		$this->assertSame( array( 'Jane Doe' ), wp_list_pluck( (array) $list->get_data(), 'name' ) );
		$this->assertSame( 200, $this->rest_get( "/wp/v2/private-example_connect/{$term_id}" )->get_status() );
	}

	/**
	 * A logged-out request has no route to the shadow terms of a post type that is not public.
	 */
	public function test_logged_out_request_has_no_private_terms_route(): void {
		$this->create_term( 'private-example', 'Jane Doe' );

		$this->start_rest_as( 0 );

		$this->assertSame( 404, $this->rest_get( '/wp/v2/private-example_connect' )->get_status() );
	}

	/**
	 * A request that is logged in when the taxonomy registers and anonymous when it is served cannot read the terms.
	 *
	 * This is a request with a login cookie and no REST nonce.
	 */
	public function test_request_without_nonce_cannot_read_private_terms(): void {
		$this->create_term( 'private-example', 'Jane Doe' );

		$this->start_rest_as( $this->create_user( 'author' ) );

		wp_set_current_user( 0 );

		$this->assertSame( 401, $this->rest_get( '/wp/v2/private-example_connect' )->get_status() );
	}

	/**
	 * Any logged-in user can read the shadow terms of a public post type.
	 */
	public function test_subscriber_can_read_public_terms(): void {
		$this->create_term( 'example', 'Acme' );

		$this->start_rest_as( $this->create_user( 'subscriber' ) );

		$list = $this->rest_get( '/wp/v2/example_connect' );

		$this->assertSame( 200, $list->get_status() );
		$this->assertSame( array( 'Acme' ), wp_list_pluck( (array) $list->get_data(), 'name' ) );
	}

	/**
	 * The registration filter can restore the default controller.
	 */
	public function test_filter_can_restore_default_controller(): void {
		$this->create_term( 'private-example', 'Jane Doe' );

		add_filter(
			'shadow_terms_register_taxonomy_args',
			static function ( array $args ): array {
				unset( $args['rest_controller_class'] );

				return $args;
			}
		);

		$this->start_rest_as( $this->create_user( 'subscriber' ) );

		$this->assertSame( 200, $this->rest_get( '/wp/v2/private-example_connect' )->get_status() );
	}
}
