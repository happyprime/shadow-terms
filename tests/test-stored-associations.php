<?php
/**
 * Class TestStoredAssociations
 *
 * Tests the post meta that stores a post's associations while it is unpublished.
 *
 * @package shadow-terms
 */

/**
 * Test the protection and restoration of stored associations.
 */
class TestStoredAssociations extends WP_UnitTestCase {

	/**
	 * Creates a post and returns the ID.
	 *
	 * @param string $post_type   The post type.
	 * @param string $post_title  The post title.
	 * @param string $post_status The post status.
	 * @return int The post ID.
	 */
	private function create_post( string $post_type, string $post_title, string $post_status = 'publish' ): int {
		$post_id = $this->factory()->post->create(
			array(
				'post_type'   => $post_type,
				'post_title'  => $post_title,
				'post_status' => $post_status,
			)
		);

		if ( is_wp_error( $post_id ) ) {
			$this->fail( "Failed to create {$post_title} post." );
		}

		return $post_id;
	}

	/**
	 * Returns the IDs of the objects that have a post's shadow term.
	 *
	 * @param int $post_id The ID of the post the shadow term belongs to.
	 * @return int[] The object IDs.
	 */
	private function objects_with_term( int $post_id ): array {
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		if ( 0 === $term_id ) {
			$this->fail( 'Expected a shadow term.' );
		}

		$object_ids = get_objects_in_term( $term_id, 'example_connect' );

		if ( is_wp_error( $object_ids ) ) {
			$this->fail( 'Failed to read the objects in the shadow term.' );
		}

		return array_map( 'intval', $object_ids );
	}

	/**
	 * A user who can edit a post cannot change its stored associations as a custom field.
	 */
	public function test_stored_associations_are_protected_meta(): void {
		$acme_id   = $this->create_post( 'example', 'Acme', 'draft' );
		$editor_id = $this->factory()->user->create( array( 'role' => 'editor' ) );

		if ( is_wp_error( $editor_id ) ) {
			$this->fail( 'Failed to create editor user.' );
		}

		wp_set_current_user( $editor_id );

		$this->assertTrue( is_protected_meta( 'example_connect_associated_posts', 'post' ) );
		$this->assertFalse( current_user_can( 'edit_post_meta', $acme_id, 'example_connect_associated_posts' ) );
		$this->assertTrue( current_user_can( 'edit_post_meta', $acme_id, 'example_note' ) );
	}

	/**
	 * Publishing skips stored posts with a post type that is not connected to the taxonomy.
	 */
	public function test_publish_skips_unconnected_post_types(): void {
		$acme_id    = $this->create_post( 'example', 'Acme', 'draft' );
		$article_id = $this->create_post( 'post', 'Article' );
		$page_id    = $this->create_post( 'page', 'About' );

		update_post_meta( $acme_id, 'example_connect_associated_posts', array( $page_id, $article_id ) );

		wp_update_post(
			array(
				'ID'          => $acme_id,
				'post_status' => 'publish',
			)
		);

		$this->assertSame( array( $article_id ), $this->objects_with_term( $acme_id ) );
	}

	/**
	 * Publishing skips stored values that are not the ID of a post.
	 */
	public function test_publish_skips_missing_posts(): void {
		$acme_id    = $this->create_post( 'example', 'Acme', 'draft' );
		$article_id = $this->create_post( 'post', 'Article' );

		// get_post( 0 ) returns the global post, which must not get the term.
		$GLOBALS['post'] = get_post( $this->create_post( 'post', 'Global' ) );

		update_post_meta( $acme_id, 'example_connect_associated_posts', array( 0, 'abc', PHP_INT_MAX, $article_id ) );

		wp_update_post(
			array(
				'ID'          => $acme_id,
				'post_status' => 'publish',
			)
		);

		$this->assertSame( array( $article_id ), $this->objects_with_term( $acme_id ) );
	}
}
