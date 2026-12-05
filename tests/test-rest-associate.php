<?php
/**
 * Class TestRestAssociate
 *
 * Tests request validation, permissions, and responses for the associate endpoint.
 *
 * @package shadow-terms
 */

/**
 * Test request validation, permissions, and responses for the associate endpoint.
 */
class TestRestAssociate extends WP_UnitTestCase {

	/**
	 * REST server used to dispatch requests.
	 *
	 * @var WP_REST_Server
	 */
	protected $rest_server;

	/**
	 * Sets up a REST server so the associate route can be dispatched.
	 */
	public function set_up(): void {
		parent::set_up();

		global $wp_rest_server;
		$wp_rest_server    = new WP_REST_Server();
		$this->rest_server = $wp_rest_server;
		do_action( 'rest_api_init' );
	}

	/**
	 * Removes the REST server created for each test, and registers the example taxonomy again.
	 */
	public function tear_down(): void {
		global $wp_rest_server;
		$wp_rest_server = null;

		\ShadowTerms\Taxonomy\register_taxonomy( 'example' );

		parent::tear_down();
	}

	/**
	 * Provides what goes wrong between finding a post's term and assigning it.
	 *
	 * @return array<string, array{string}> The cases.
	 */
	public function data_assignment_failure(): array {
		return array(
			// wp_set_object_terms() skips a term ID that does not exist and returns an empty list.
			'the term is deleted'          => array( 'delete' ),
			'the taxonomy is unregistered' => array( 'unregister' ),
		);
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
	 * Creates a post and returns the ID.
	 *
	 * @param string $post_type   The post type.
	 * @param string $post_title  The post title.
	 * @param int    $author      The post author ID.
	 * @param string $post_status The post status.
	 * @return int The post ID.
	 */
	private function create_post( string $post_type, string $post_title, int $author = 0, string $post_status = 'publish' ): int {
		$post_id = $this->factory()->post->create(
			array(
				'post_type'   => $post_type,
				'post_title'  => $post_title,
				'post_status' => $post_status,
				'post_author' => $author,
			)
		);

		if ( is_wp_error( $post_id ) ) {
			$this->fail( "Failed to create {$post_title} post." );
		}

		return $post_id;
	}

	/**
	 * Dispatches an associate request.
	 *
	 * @param array<string, mixed> $params The request parameters.
	 * @return WP_REST_Response The response.
	 */
	private function associate( array $params ): WP_REST_Response {
		$request = new WP_REST_Request( 'POST', '/shadow-terms/v1/associate' );

		foreach ( $params as $key => $value ) {
			$request->set_param( $key, $value );
		}

		return $this->rest_server->dispatch( $request );
	}

	/**
	 * Returns the slugs of a post's example_connect terms.
	 *
	 * @param int $post_id The post ID.
	 * @return string[] The term slugs.
	 */
	private function term_slugs( int $post_id ): array {
		$terms = wp_get_object_terms( $post_id, 'example_connect', array( 'fields' => 'slugs' ) );

		if ( is_wp_error( $terms ) ) {
			$this->fail( 'Failed to read terms.' );
		}

		return array_map( 'strval', $terms );
	}

	/**
	 * Returns the error code of a response.
	 *
	 * @param WP_REST_Response $response The response.
	 * @return string The error code. Empty if the response is not an error.
	 */
	private function error_code( WP_REST_Response $response ): string {
		$error = $response->as_error();

		return $error ? (string) $error->get_error_code() : '';
	}

	/**
	 * A request missing either ID is rejected before it reaches the handler.
	 */
	public function test_missing_ids_are_rejected(): void {
		wp_set_current_user( $this->create_user( 'editor' ) );

		$this->assertSame( 400, $this->associate( array() )->get_status() );
		$this->assertSame(
			400,
			$this->associate(
				array(
					'postId'           => 0,
					'associatedPostId' => 0,
				)
			)->get_status()
		);
	}

	/**
	 * A contributor cannot attach a shadow term to a post they cannot edit.
	 */
	public function test_contributor_cannot_associate_another_users_post(): void {
		$acme_id    = $this->create_post( 'example', 'Acme' );
		$article_id = $this->create_post( 'post', 'Article', $this->create_user( 'editor' ) );

		wp_set_current_user( $this->create_user( 'contributor' ) );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 403, $response->get_status() );
		$this->assertSame( array(), $this->term_slugs( $article_id ) );
	}

	/**
	 * An author can attach a shadow term to their own post.
	 */
	public function test_author_can_associate_own_post(): void {
		$author_id  = $this->create_user( 'author' );
		$acme_id    = $this->create_post( 'example', 'Acme' );
		$article_id = $this->create_post( 'post', 'Article', $author_id );

		wp_set_current_user( $author_id );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 200, $response->get_status() );
		$this->assertSame( array( 'acme' ), $this->term_slugs( $article_id ) );
	}

	/**
	 * A post that does not exist cannot be associated.
	 */
	public function test_missing_associated_post_is_rejected(): void {
		$acme_id = $this->create_post( 'example', 'Acme' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => PHP_INT_MAX,
			)
		);

		$this->assertSame( 403, $response->get_status() );
	}

	/**
	 * A shadow post that does not exist cannot be associated.
	 */
	public function test_missing_shadow_post_is_rejected(): void {
		$article_id = $this->create_post( 'post', 'Article' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => PHP_INT_MAX,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 403, $response->get_status() );
	}

	/**
	 * A contributor cannot store an association on a draft they cannot read.
	 */
	public function test_contributor_cannot_associate_with_another_users_draft(): void {
		$contributor_id = $this->create_user( 'contributor' );
		$acme_id        = $this->create_post( 'example', 'Acme', $this->create_user( 'editor' ), 'draft' );
		$article_id     = $this->create_post( 'post', 'Article', $contributor_id, 'draft' );

		wp_set_current_user( $contributor_id );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 403, $response->get_status() );
		$this->assertSame( '', get_post_meta( $acme_id, 'example_connect_associated_posts', true ) );
	}

	/**
	 * An author can store an association on their own draft.
	 */
	public function test_author_can_associate_with_own_draft(): void {
		$author_id  = $this->create_user( 'author' );
		$acme_id    = $this->create_post( 'example', 'Acme', $author_id, 'draft' );
		$article_id = $this->create_post( 'post', 'Article', $author_id );

		wp_set_current_user( $author_id );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 200, $response->get_status() );
		$this->assertSame( array( $article_id ), get_post_meta( $acme_id, 'example_connect_associated_posts', true ) );
	}

	/**
	 * An editor can store an association on another user's draft.
	 */
	public function test_editor_can_associate_with_another_users_draft(): void {
		$acme_id    = $this->create_post( 'example', 'Acme', $this->create_user( 'author' ), 'draft' );
		$article_id = $this->create_post( 'post', 'Article' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 200, $response->get_status() );
		$this->assertSame( array( $article_id ), get_post_meta( $acme_id, 'example_connect_associated_posts', true ) );
	}

	/**
	 * The response lists every associated post, past the site's posts_per_page.
	 *
	 * @dataProvider data_shadow_post_status
	 *
	 * @param string $status The shadow post's status.
	 */
	public function test_response_lists_every_associated_post( string $status ): void {
		$acme_id        = $this->create_post( 'example', 'Acme', 0, $status );
		$posts_per_page = (int) get_option( 'posts_per_page' );
		$article_ids    = array();

		wp_set_current_user( $this->create_user( 'editor' ) );

		for ( $i = 1; $i <= $posts_per_page; $i++ ) {
			$article_id    = $this->create_post( 'post', "Article {$i}" );
			$article_ids[] = $article_id;

			$this->associate(
				array(
					'postId'           => $acme_id,
					'associatedPostId' => $article_id,
				)
			);
		}

		$last_id       = $this->create_post( 'post', 'Last article' );
		$article_ids[] = $last_id;

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $last_id,
			)
		);

		$data = (array) $response->get_data();

		$this->assertSame( 200, $response->get_status() );
		$this->assertTrue( $data['success'] );
		$this->assertSame( '', $data['message'] );
		$this->assertEqualsCanonicalizing( $article_ids, $data['posts'] );
	}

	/**
	 * Returns the statuses of a shadow post that the route handles in different ways.
	 *
	 * @return array<string, array{string}> The statuses.
	 */
	public function data_shadow_post_status(): array {
		return array(
			'published' => array( 'publish' ),
			'draft'     => array( 'draft' ),
		);
	}

	/**
	 * A post whose type has no shadow taxonomy has no term to give.
	 */
	public function test_post_type_without_shadow_taxonomy_is_rejected(): void {
		$unexample_id = $this->create_post( 'unexample', 'Initech' );
		$article_id   = $this->create_post( 'post', 'Article' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => $unexample_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 400, $response->get_status() );
		$this->assertSame( 'shadow_terms_no_taxonomy', $this->error_code( $response ) );
	}

	/**
	 * A published post whose title cannot name a term has no term to give.
	 */
	public function test_published_post_without_a_term_is_rejected(): void {
		// Core refuses a post with no title, content, or excerpt.
		$untitled_id = $this->factory()->post->create(
			array(
				'post_type'    => 'example',
				'post_title'   => '',
				'post_content' => 'Content that lets the title be empty.',
				'post_status'  => 'publish',
			)
		);

		if ( is_wp_error( $untitled_id ) ) {
			$this->fail( 'Failed to create the untitled post.' );
		}

		$article_id = $this->create_post( 'post', 'Article' );

		$this->assertSame( 0, \ShadowTerms\API\get_term_id( $untitled_id ) );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => $untitled_id,
				'associatedPostId' => $article_id,
			)
		);

		$this->assertSame( 409, $response->get_status() );
		$this->assertSame( 'shadow_terms_no_term', $this->error_code( $response ) );
	}

	/**
	 * A term that cannot be assigned gives an error, not success.
	 *
	 * The failure happens in the `get_example_connect` filter, which core applies when the route reads the term it found.
	 *
	 * @dataProvider data_assignment_failure
	 *
	 * @param string $failure `delete` to delete the term, or `unregister` to unregister its taxonomy.
	 */
	public function test_term_that_cannot_be_assigned_is_an_error( string $failure ): void {
		$acme_id    = $this->create_post( 'example', 'Acme' );
		$article_id = $this->create_post( 'post', 'Article' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$fail = static function ( $term ) use ( $failure, &$fail ) {
			remove_filter( 'get_example_connect', $fail );

			if ( 'delete' === $failure ) {
				wp_delete_term( $term->term_id, 'example_connect' );
			} else {
				unregister_taxonomy( 'example_connect' );
			}

			return $term;
		};

		add_filter( 'get_example_connect', $fail );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $article_id,
			)
		);

		\ShadowTerms\Taxonomy\register_taxonomy( 'example' );

		$this->assertSame( 500, $response->get_status() );
		$this->assertSame( 'shadow_terms_not_assigned', $this->error_code( $response ) );
		$this->assertSame( array(), $this->term_slugs( $article_id ) );
	}

	/**
	 * A post type that is not connected to the shadow taxonomy is not given a term.
	 */
	public function test_unconnected_post_type_is_not_associated(): void {
		$acme_id = $this->create_post( 'example', 'Acme' );
		$page_id = $this->create_post( 'page', 'About' );

		wp_set_current_user( $this->create_user( 'editor' ) );

		$response = $this->associate(
			array(
				'postId'           => $acme_id,
				'associatedPostId' => $page_id,
			)
		);

		$this->assertSame( 400, $response->get_status() );
		$this->assertSame( 'shadow_terms_not_connected', $this->error_code( $response ) );
		$this->assertSame( array(), $this->term_slugs( $page_id ) );
	}
}
