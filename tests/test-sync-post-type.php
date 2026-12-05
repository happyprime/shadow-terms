<?php
/**
 * Class TestSyncPostType
 *
 * Tests creating and linking the shadow terms of a post type's existing posts.
 *
 * @package shadow-terms
 */

/**
 * Test that each published post of a post type ends with one linked shadow term.
 */
class TestSyncPostType extends WP_UnitTestCase {

	/**
	 * Registers the example taxonomy again without the test's filter, and removes the test's post type.
	 */
	public function tear_down(): void {
		remove_all_filters( 'shadow_terms_register_taxonomy_args' );
		\ShadowTerms\Taxonomy\register_taxonomy( 'example' );

		if ( post_type_exists( 'late-example' ) ) {
			unregister_post_type( 'late-example' );
		}

		parent::tear_down();
	}

	/**
	 * Provides the statuses of a post that is not published.
	 *
	 * @return array<string, array{string}> The cases.
	 */
	public function data_unpublished_status(): array {
		return array(
			'draft'     => array( 'draft' ),
			'pending'   => array( 'pending' ),
			'private'   => array( 'private' ),
			'scheduled' => array( 'future' ),
			'trash'     => array( 'trash' ),
		);
	}

	/**
	 * Provides which of two posts that share a term from before 1.3.0 has the term's slug, whether the other is saved before the sync, and whether the shadow taxonomy is hierarchical.
	 *
	 * @return array<string, array{bool, bool, bool}> The cases.
	 */
	public function data_shared_legacy_term(): array {
		return array(
			'lower ID has the slug'                     => array( true, false, true ),
			'higher ID has the slug'                    => array( false, false, true ),
			'lower ID has the slug, other saved first'  => array( true, true, true ),
			'higher ID has the slug, other saved first' => array( false, true, true ),
			'lower ID has the slug, not hierarchical'   => array( true, false, false ),
			'higher ID has the slug, not hierarchical'  => array( false, false, false ),
		);
	}

	/**
	 * Provides post types the sync refuses, and the error code for each.
	 *
	 * @return array<string, array{string, string}> The cases.
	 */
	public function data_refused_post_type(): array {
		return array(
			'unknown'                  => array( 'no-such-type', 'shadow_terms_unknown_post_type' ),
			'no support'               => array( 'unexample', 'shadow_terms_unsupported_post_type' ),
			'support with no taxonomy' => array( 'late-example', 'shadow_terms_unregistered_taxonomy' ),
		);
	}

	/**
	 * Registers the example taxonomy as hierarchical or not.
	 *
	 * @param bool $hierarchical Whether the taxonomy is hierarchical.
	 */
	private function set_hierarchical( bool $hierarchical ): void {
		add_filter(
			'shadow_terms_register_taxonomy_args',
			static function ( array $args ) use ( $hierarchical ): array {
				$args['hierarchical'] = $hierarchical;

				return $args;
			}
		);

		\ShadowTerms\Taxonomy\register_taxonomy( 'example' );
	}

	/**
	 * Creates an example post and returns the ID.
	 *
	 * @param string $title  The post title.
	 * @param string $status The post status.
	 * @param string $date   The post date. Empty for now.
	 * @param string $slug   The post slug. Empty to let WordPress choose.
	 * @return int The post ID.
	 */
	private function create_post( string $title, string $status = 'publish', string $date = '', string $slug = '' ): int {
		$args = array(
			'post_type'   => 'example',
			'post_title'  => $title,
			'post_status' => $status,
			'post_name'   => $slug,
		);

		if ( '' !== $date ) {
			$args['post_date'] = $date;
		}

		$post_id = $this->factory()->post->create( $args );

		if ( is_wp_error( $post_id ) ) {
			$this->fail( "Failed to create {$title} post." );
		}

		return $post_id;
	}

	/**
	 * Creates a published example post with no shadow term, as one published before its post type had support.
	 *
	 * @param string $title The post title.
	 * @param string $slug  The post slug. Empty to let WordPress choose.
	 * @return int The post ID.
	 */
	private function create_post_without_term( string $title, string $slug = '' ): int {
		remove_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10 );
		$post_id = $this->create_post( $title, 'publish', '', $slug );
		add_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10, 4 );

		return $post_id;
	}

	/**
	 * Creates a published post with a term named for its title, as versions before 1.3.0 did.
	 *
	 * Those versions stored no link, and created no term for a title that already had one.
	 *
	 * @param string $title The post title.
	 * @param string $slug  The post slug. Empty to let WordPress choose.
	 * @return int The post ID.
	 */
	private function create_legacy_post( string $title, string $slug = '' ): int {
		$post_id = $this->create_post_without_term( $title, $slug );

		if ( ! get_term_by( 'name', $title, 'example_connect' ) ) {
			wp_insert_term( $title, 'example_connect' );
		}

		return $post_id;
	}

	/**
	 * Creates a post that can take example shadow terms and returns the ID.
	 *
	 * @return int The post ID.
	 */
	private function create_article(): int {
		$post_id = $this->factory()->post->create( array( 'post_title' => 'Article' ) );

		if ( is_wp_error( $post_id ) ) {
			$this->fail( 'Failed to create article.' );
		}

		return $post_id;
	}

	/**
	 * Runs the sync on the example post type.
	 *
	 * @param int $batch_size The number of posts to read at once.
	 * @return array{created: int, linked: int, already_linked: int, untitled: int, failed: array<int, string>} The result.
	 */
	private function sync( int $batch_size = 100 ): array {
		$result = \ShadowTerms\Sync\sync_post_type( 'example', $batch_size );

		if ( is_wp_error( $result ) ) {
			$this->fail( $result->get_error_message() );
		}

		return $result;
	}

	/**
	 * Returns the result of a sync where no post failed.
	 *
	 * @param int $created        The number of terms created.
	 * @param int $linked         The number of terms linked.
	 * @param int $already_linked The number of posts that were already linked.
	 * @param int $untitled       The number of posts skipped because they have no title.
	 * @return array{created: int, linked: int, already_linked: int, untitled: int, failed: array<int, string>} The result.
	 */
	private function outcome( int $created, int $linked, int $already_linked, int $untitled = 0 ): array {
		return array(
			'created'        => $created,
			'linked'         => $linked,
			'already_linked' => $already_linked,
			'untitled'       => $untitled,
			'failed'         => array(),
		);
	}

	/**
	 * Returns the IDs of the example shadow terms with a name.
	 *
	 * @param string $name The term name.
	 * @return int[] The term IDs.
	 */
	private function term_ids_named( string $name ): array {
		$term_ids = get_terms(
			array(
				'taxonomy'   => 'example_connect',
				'name'       => $name,
				'hide_empty' => false,
				'fields'     => 'ids',
			)
		);

		return is_array( $term_ids ) ? array_map( 'intval', $term_ids ) : array();
	}

	/**
	 * Returns every example shadow term as ID => name, sorted by ID.
	 *
	 * @return array<int, string> The term names by ID.
	 */
	private function all_terms(): array {
		$terms = get_terms(
			array(
				'taxonomy'   => 'example_connect',
				'hide_empty' => false,
				'fields'     => 'id=>name',
			)
		);
		$terms = is_array( $terms ) ? $terms : array();

		ksort( $terms );

		return $terms;
	}

	/**
	 * Returns the IDs of a post's example shadow terms.
	 *
	 * @param int $post_id The post ID.
	 * @return int[] The term IDs.
	 */
	private function object_term_ids( int $post_id ): array {
		$term_ids = wp_get_object_terms( $post_id, 'example_connect', array( 'fields' => 'ids' ) );

		return is_array( $term_ids ) ? array_map( 'intval', $term_ids ) : array();
	}

	/**
	 * Returns the IDs of the objects that have an example shadow term.
	 *
	 * @param int $term_id The term ID.
	 * @return int[] The object IDs.
	 */
	private function objects_in_term( int $term_id ): array {
		$object_ids = get_objects_in_term( $term_id, 'example_connect' );

		return is_array( $object_ids ) ? array_map( 'intval', $object_ids ) : array();
	}

	/**
	 * Asserts that a post and a term named for its title store each other's ID, and returns the term ID.
	 *
	 * @param int $post_id The post ID.
	 * @return int The term ID.
	 */
	private function assert_owns_term( int $post_id ): int {
		$term_id = absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) );
		$term    = get_term( $term_id, 'example_connect' );

		$this->assertInstanceOf( WP_Term::class, $term );
		$this->assertSame( $post_id, absint( get_term_meta( $term_id, '_shadow_terms_post_id', true ) ) );
		$this->assertSame( get_post_field( 'post_title', $post_id ), $term->name );

		return $term_id;
	}

	/**
	 * Each published post with no term gets its own.
	 */
	public function test_creates_a_term_for_each_post_with_none(): void {
		$post_ids = array(
			$this->create_post_without_term( 'Apple' ),
			$this->create_post_without_term( 'Banana' ),
			$this->create_post_without_term( 'Cherry' ),
		);

		$this->assertSame( array(), $this->all_terms() );
		$this->assertSame( $this->outcome( 3, 0, 0 ), $this->sync() );

		$term_ids = array_map( array( $this, 'assert_owns_term' ), $post_ids );

		$this->assertCount( 3, array_unique( $term_ids ) );
		$this->assertCount( 3, $this->all_terms() );
	}

	/**
	 * A second run creates, links, and changes nothing.
	 */
	public function test_second_run_changes_nothing(): void {
		$this->create_post_without_term( 'Apple' );
		$this->create_post_without_term( 'Banana' );
		$this->create_legacy_post( 'Cherry' );
		$this->create_post( 'Damson' );

		$this->assertSame( $this->outcome( 2, 1, 1 ), $this->sync() );

		$terms = $this->all_terms();

		$this->assertSame( $this->outcome( 0, 0, 4 ), $this->sync() );
		$this->assertSame( $terms, $this->all_terms() );
	}

	/**
	 * A post that is not published gets no term.
	 *
	 * @dataProvider data_unpublished_status
	 *
	 * @param string $status The post status.
	 */
	public function test_skips_posts_that_are_not_published( string $status ): void {
		$date         = 'future' === $status ? gmdate( 'Y-m-d H:i:s', time() + DAY_IN_SECONDS ) : '';
		$skipped_id   = $this->create_post( 'Apple', $status, $date );
		$published_id = $this->create_post_without_term( 'Banana' );

		$this->assertSame( $status, get_post_status( $skipped_id ) );
		$this->assertSame( $this->outcome( 1, 0, 0 ), $this->sync() );
		$this->assert_owns_term( $published_id );
		$this->assertSame( '', get_post_meta( $skipped_id, '_shadow_terms_term_id', true ) );
		$this->assertSame( array(), $this->term_ids_named( 'Apple' ) );
	}

	/**
	 * A term from before 1.3.0 is linked to its post, and no second term is made.
	 */
	public function test_links_a_legacy_term_without_making_another(): void {
		$post_id   = $this->create_legacy_post( 'Elm' );
		$old_terms = $this->term_ids_named( 'Elm' );

		$this->assertCount( 1, $old_terms );

		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $old_terms[0], 'example_connect' );

		$this->assertSame( $this->outcome( 0, 1, 0 ), $this->sync() );
		$this->assertSame( $old_terms[0], $this->assert_owns_term( $post_id ) );
		$this->assertSame( $old_terms, $this->term_ids_named( 'Elm' ) );
		$this->assertSame( $old_terms, $this->object_term_ids( $article_id ) );
	}

	/**
	 * A term whose stored post does not link back is linked to the post with its name.
	 *
	 * An imported term keeps the post ID from the site it came from.
	 */
	public function test_links_a_term_whose_stored_post_does_not_link_back(): void {
		$post_id   = $this->create_legacy_post( 'Elm' );
		$old_terms = $this->term_ids_named( 'Elm' );

		update_term_meta( $old_terms[0], '_shadow_terms_post_id', $this->factory()->post->create( array( 'post_type' => 'page' ) ) );

		$this->assertSame( $this->outcome( 0, 1, 0 ), $this->sync() );
		$this->assertSame( $old_terms[0], $this->assert_owns_term( $post_id ) );
		$this->assertSame( $old_terms, $this->term_ids_named( 'Elm' ) );
	}

	/**
	 * Of two posts that share a term from before 1.3.0, the one with the term's slug keeps it and its associations, whatever its ID.
	 *
	 * @dataProvider data_shared_legacy_term
	 *
	 * @param bool $lower_has_slug    Whether the post with the lower ID has the term's slug.
	 * @param bool $other_saved_first Whether the post without the term's slug is saved before the sync.
	 * @param bool $hierarchical      Whether the shadow taxonomy is hierarchical.
	 */
	public function test_post_with_the_slug_keeps_a_shared_legacy_term( bool $lower_has_slug, bool $other_saved_first, bool $hierarchical ): void {
		$this->set_hierarchical( $hierarchical );

		// The legacy term's slug comes from the title, so it is `annual-report`.
		$first_id  = $this->create_legacy_post( 'Annual Report', $lower_has_slug ? 'annual-report' : 'old-annual-report' );
		$second_id = $this->create_legacy_post( 'Annual Report', $lower_has_slug ? 'old-annual-report' : 'annual-report' );
		$holder_id = $lower_has_slug ? $first_id : $second_id;
		$other_id  = $lower_has_slug ? $second_id : $first_id;
		$old_terms = $this->term_ids_named( 'Annual Report' );

		$this->assertCount( 1, $old_terms );
		$this->assertSame( 'annual-report', get_post_field( 'post_name', $holder_id ) );

		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $old_terms[0], 'example_connect' );

		if ( $other_saved_first ) {
			wp_update_post( array( 'ID' => $other_id ) );
		}

		$this->assertSame( $other_saved_first ? $this->outcome( 0, 1, 1 ) : $this->outcome( 1, 1, 0 ), $this->sync() );

		$other_term_id = $this->assert_owns_term( $other_id );

		$this->assertSame( $old_terms[0], $this->assert_owns_term( $holder_id ) );
		$this->assertNotSame( $old_terms[0], $other_term_id );
		$this->assertSame( $old_terms, $this->object_term_ids( $article_id ) );
		$this->assertSame( array(), $this->objects_in_term( $other_term_id ) );
	}

	/**
	 * A new term goes to the existing posts of a connected type stored on its post, and each keeps its other shadow terms.
	 */
	public function test_new_term_restores_stored_associations(): void {
		$linked_id  = $this->create_post( 'Acme' );
		$post_id    = $this->create_post_without_term( 'Globex' );
		$article_id = $this->create_article();
		$page_id    = $this->factory()->post->create( array( 'post_type' => 'page' ) );
		$other_term = \ShadowTerms\API\get_term_id( $linked_id );

		// get_post( 0 ) returns the global post, which must not get the term.
		$GLOBALS['post'] = get_post( $this->create_article() );

		wp_set_object_terms( $article_id, $other_term, 'example_connect' );
		update_post_meta( $post_id, 'example_connect_associated_posts', array( 0, 'abc', PHP_INT_MAX, $page_id, $article_id ) );

		$this->assertSame( $this->outcome( 1, 0, 1 ), $this->sync() );

		$term_id = $this->assert_owns_term( $post_id );

		$this->assertEqualsCanonicalizing( array( $other_term, $term_id ), $this->object_term_ids( $article_id ) );
		$this->assertSame( array( $article_id ), $this->objects_in_term( $term_id ) );
	}

	/**
	 * Posts beyond the first batch are handled, and no query reads more than one batch.
	 */
	public function test_handles_more_posts_than_one_batch(): void {
		$post_ids = array(
			$this->create_post_without_term( 'Apple' ),
			$this->create_post_without_term( 'Banana' ),
			$this->create_post_without_term( 'Cherry' ),
			$this->create_post_without_term( 'Damson' ),
			$this->create_post_without_term( 'Elm' ),
		);
		$sizes    = array();

		add_action(
			'pre_get_posts',
			static function ( WP_Query $query ) use ( &$sizes ): void {
				if ( 'example' === $query->get( 'post_type' ) ) {
					$sizes[] = $query->get( 'posts_per_page' );
				}
			}
		);

		$this->assertSame( $this->outcome( 5, 0, 0 ), $this->sync( 2 ) );
		$this->assertSame( array( 2, 2, 2 ), $sizes );

		array_map( array( $this, 'assert_owns_term' ), $post_ids );
	}

	/**
	 * A post whose term cannot be created is reported, and the others are still handled.
	 */
	public function test_reports_a_post_whose_term_cannot_be_created(): void {
		$failed_id = $this->create_post_without_term( 'Apple' );
		$post_id   = $this->create_post_without_term( 'Banana' );

		add_filter(
			'pre_insert_term',
			static function ( $term ) {
				return 'Apple' === $term ? new WP_Error( 'test_refused', 'Refused.' ) : $term;
			}
		);

		$result = $this->sync();

		$this->assertSame( array( $failed_id => 'Refused.' ), $result['failed'] );
		$this->assertSame( 1, $result['created'] );
		$this->assert_owns_term( $post_id );
	}

	/**
	 * A published post with no title is counted on its own and gets no term, and one with a linked term is already linked.
	 */
	public function test_counts_posts_with_no_title_as_untitled(): void {
		// Core refuses a post with no title, content, or excerpt.
		$untitled_id = $this->factory()->post->create(
			array(
				'post_type'    => 'example',
				'post_title'   => '',
				'post_content' => 'Content that lets the title be empty.',
				'post_status'  => 'publish',
			)
		);
		$emptied_id  = $this->create_post( 'Apple' );
		$term_id     = \ShadowTerms\API\get_term_id( $emptied_id );

		if ( is_wp_error( $untitled_id ) ) {
			$this->fail( 'Failed to create the untitled post.' );
		}

		wp_update_post(
			array(
				'ID'         => $emptied_id,
				'post_title' => '',
			)
		);

		$this->assertSame( $this->outcome( 0, 0, 1, 1 ), $this->sync() );
		$this->assertSame( 0, \ShadowTerms\API\get_term_id( $untitled_id ) );
		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $emptied_id ) );
		$this->assertSame( array( $term_id => 'Apple' ), $this->all_terms() );
	}

	/**
	 * A post type that is unknown, has no support, or has no shadow taxonomy is refused.
	 *
	 * @dataProvider data_refused_post_type
	 *
	 * @param string $post_type The post type.
	 * @param string $code      The expected error code.
	 */
	public function test_refuses_a_post_type_without_a_shadow_taxonomy( string $post_type, string $code ): void {
		// Support added after `init` has no shadow taxonomy.
		register_post_type(
			'late-example',
			array(
				'public'   => true,
				'supports' => array(
					'title',
					'shadow-terms' => array( 'post' ),
				),
			)
		);

		$result = \ShadowTerms\Sync\sync_post_type( $post_type );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( $code, $result->get_error_code() );
	}
}
