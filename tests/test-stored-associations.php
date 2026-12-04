<?php
/**
 * Class TestStoredAssociations
 *
 * Tests the post meta that stores a post's associations while it is unpublished.
 *
 * @package shadow-terms
 */

/**
 * Test the protection of stored associations.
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
}
