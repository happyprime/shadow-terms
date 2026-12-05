<?php
/**
 * Class TestTermLink
 *
 * Tests the stored link between a post and its shadow term.
 *
 * @package shadow-terms
 */

/**
 * Test that each published post owns one shadow term, whatever its title or slug.
 */
class TestTermLink extends WP_UnitTestCase {

	/**
	 * Registers the example taxonomy again without the test's filter, and removes the REST server.
	 */
	public function tear_down(): void {
		global $wp_rest_server;
		$wp_rest_server = null;

		remove_all_filters( 'shadow_terms_register_taxonomy_args' );
		\ShadowTerms\Taxonomy\register_taxonomy( 'example' );

		parent::tear_down();
	}

	/**
	 * Provides whether the shadow taxonomy is hierarchical.
	 *
	 * @return array<string, array{bool}> The cases.
	 */
	public function data_hierarchical(): array {
		return array(
			'hierarchical'     => array( true ),
			'not hierarchical' => array( false ),
		);
	}

	/**
	 * Provides the order two posts are saved in, and whether the shadow taxonomy is hierarchical.
	 *
	 * @return array<string, array{bool, bool}> The cases.
	 */
	public function data_save_order(): array {
		return array(
			'first post saved first, hierarchical'      => array( true, true ),
			'second post saved first, hierarchical'     => array( false, true ),
			'first post saved first, not hierarchical'  => array( true, false ),
			'second post saved first, not hierarchical' => array( false, false ),
		);
	}

	/**
	 * Provides the statuses a published post can leave for and come back from.
	 *
	 * @return array<string, array{string}> The cases.
	 */
	public function data_unpublished_status(): array {
		return array(
			'draft'   => array( 'draft' ),
			'pending' => array( 'pending' ),
			'private' => array( 'private' ),
			'trash'   => array( 'trash' ),
		);
	}

	/**
	 * Provides stored IDs that name no term of the shadow taxonomy and no post.
	 *
	 * Null stands for the ID of the default category.
	 *
	 * @return array<string, array{int|string|null}> The cases.
	 */
	public function data_bad_stored_id(): array {
		return array(
			'zero'                       => array( 0 ),
			'a string'                   => array( 'abc' ),
			'an ID that does not exist'  => array( PHP_INT_MAX ),
			'a term of another taxonomy' => array( null ),
		);
	}

	/**
	 * Provides a term with no link, a published post that may have its name, and whether a new post with the name takes the term.
	 *
	 * @return array<string, array{string, string, bool, bool}> The term's slug, the slug of a published post with the name (empty for none), whether the term stores a post that does not link back, and whether the new post takes the term.
	 */
	public function data_unlinked_term_and_new_post(): array {
		return array(
			'unique title, same slug'                => array( 'acme', '', false, true ),
			'unique title, other slug'               => array( 'acme-inc', '', false, true ),
			'unique title, term stores another post' => array( 'acme', '', true, true ),
			'shared title, same slug'                => array( 'acme', 'acme-inc', false, true ),
			'shared title, other slug'               => array( 'acme', 'acme', false, false ),
		);
	}

	/**
	 * Provides which of two posts that share a term from before 1.3.0 stops being published, and how.
	 *
	 * @return array<string, array{bool, string}> Whether the post with the term's slug leaves, and the status it leaves publish for. `delete` deletes it.
	 */
	public function data_legacy_twin_leaves(): array {
		return array(
			'post with the slug unpublished'     => array( true, 'draft' ),
			'post with the slug trashed'         => array( true, 'trash' ),
			'post with the slug deleted'         => array( true, 'delete' ),
			'post with another slug unpublished' => array( false, 'draft' ),
			'post with another slug trashed'     => array( false, 'trash' ),
			'post with another slug deleted'     => array( false, 'delete' ),
		);
	}

	/**
	 * Provides how a copy of a post gets the post's link, and what happens to the copy after.
	 *
	 * @return array<string, array{string, bool, string}> The copy's status, whether it is saved after the link is copied, and the status it leaves publish for. `delete` deletes it.
	 */
	public function data_copied_link(): array {
		return array(
			'draft copy published, then unpublished'  => array( 'draft', true, 'draft' ),
			'draft copy published, then deleted'      => array( 'draft', true, 'delete' ),
			'published copy saved, then unpublished'  => array( 'publish', true, 'draft' ),
			'published copy saved, then deleted'      => array( 'publish', true, 'delete' ),
			'published copy unpublished with no save' => array( 'publish', false, 'draft' ),
			'published copy deleted with no save'     => array( 'publish', false, 'delete' ),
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
	 * @param string $slug   The post slug. Empty to let WordPress choose.
	 * @return int The post ID.
	 */
	private function create_post( string $title, string $status = 'publish', string $slug = '' ): int {
		$post_id = $this->factory()->post->create(
			array(
				'post_type'   => 'example',
				'post_title'  => $title,
				'post_status' => $status,
				'post_name'   => $slug,
			)
		);

		if ( is_wp_error( $post_id ) ) {
			$this->fail( "Failed to create {$title} post." );
		}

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
		remove_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10 );
		$post_id = $this->create_post( $title, 'publish', $slug );
		add_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10, 4 );

		if ( ! get_term_by( 'name', $title, 'example_connect' ) ) {
			wp_insert_term( $title, 'example_connect' );
		}

		return $post_id;
	}

	/**
	 * Updates a post with no sync, as versions before 1.3.0 did when the change left the term as it was.
	 *
	 * @param int                  $post_id The post ID.
	 * @param array<string, mixed> $fields  The fields to change.
	 */
	private function update_legacy_post( int $post_id, array $fields ): void {
		remove_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10 );
		$this->update_post( $post_id, $fields );
		add_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10, 4 );
	}

	/**
	 * Creates an example shadow term with no link and returns the ID.
	 *
	 * @param string $name The term name.
	 * @param string $slug The term slug.
	 * @return int The term ID.
	 */
	private function create_unlinked_term( string $name, string $slug ): int {
		$term = wp_insert_term( $name, 'example_connect', array( 'slug' => $slug ) );

		if ( is_wp_error( $term ) ) {
			$this->fail( "Failed to create {$name} term." );
		}

		return (int) $term['term_id'];
	}

	/**
	 * Returns the slug of an example shadow term.
	 *
	 * @param int $term_id The term ID.
	 * @return string The slug. Empty if the term does not exist.
	 */
	private function term_slug( int $term_id ): string {
		$term = get_term( $term_id, 'example_connect' );

		return $term instanceof WP_Term ? $term->slug : '';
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
	 * Updates a post.
	 *
	 * @param int                  $post_id The post ID.
	 * @param array<string, mixed> $fields  The fields to change. Empty to save the post as it is.
	 */
	private function update_post( int $post_id, array $fields ): void {
		$fields['ID'] = $post_id;

		wp_update_post( $fields );
	}

	/**
	 * Asks the associate route, as an editor, to give a post's shadow term to an article.
	 *
	 * @param int $post_id    The ID of the post whose term is given.
	 * @param int $article_id The ID of the article that receives the term.
	 * @return WP_REST_Response The response.
	 */
	private function associate( int $post_id, int $article_id ): WP_REST_Response {
		$editor_id = $this->factory()->user->create( array( 'role' => 'editor' ) );

		if ( is_wp_error( $editor_id ) ) {
			$this->fail( 'Failed to create editor user.' );
		}

		wp_set_current_user( $editor_id );

		$request = new WP_REST_Request( 'POST', '/shadow-terms/v1/associate' );
		$request->set_param( 'postId', $post_id );
		$request->set_param( 'associatedPostId', $article_id );

		return rest_do_request( $request );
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
	 * Returns the IDs of every example shadow term, sorted.
	 *
	 * @return int[] The term IDs.
	 */
	private function all_term_ids(): array {
		$term_ids = get_terms(
			array(
				'taxonomy'   => 'example_connect',
				'hide_empty' => false,
				'fields'     => 'ids',
			)
		);
		$term_ids = is_array( $term_ids ) ? array_map( 'intval', $term_ids ) : array();

		sort( $term_ids );

		return $term_ids;
	}

	/**
	 * Returns the shadow term IDs of posts, sorted.
	 *
	 * @param int[] $post_ids The post IDs.
	 * @return int[] The term IDs.
	 */
	private function term_ids_of( array $post_ids ): array {
		$term_ids = array_map( '\ShadowTerms\API\get_term_id', $post_ids );

		sort( $term_ids );

		return $term_ids;
	}

	/**
	 * Returns the name of an example shadow term.
	 *
	 * @param int $term_id The term ID.
	 * @return string The name. Empty if the term does not exist.
	 */
	private function term_name( int $term_id ): string {
		$term = get_term( $term_id, 'example_connect' );

		return $term instanceof WP_Term ? $term->name : '';
	}

	/**
	 * Two published posts with one title each get their own term.
	 *
	 * @dataProvider data_hierarchical
	 *
	 * @param bool $hierarchical Whether the shadow taxonomy is hierarchical.
	 */
	public function test_posts_with_one_title_get_their_own_terms( bool $hierarchical ): void {
		$this->set_hierarchical( $hierarchical );

		$first_id  = $this->create_post( 'Annual Report' );
		$second_id = $this->create_post( 'Annual Report' );

		$first_term_id  = \ShadowTerms\API\get_term_id( $first_id );
		$second_term_id = \ShadowTerms\API\get_term_id( $second_id );

		$this->assertNotSame( 0, $first_term_id );
		$this->assertNotSame( 0, $second_term_id );
		$this->assertNotSame( $first_term_id, $second_term_id );
		$this->assertCount( 2, $this->term_ids_named( 'Annual Report' ) );
	}

	/**
	 * Unpublishing one of two posts with one title deletes only its own term.
	 */
	public function test_unpublishing_one_post_keeps_the_other_posts_term(): void {
		$first_id      = $this->create_post( 'Annual Report' );
		$second_id     = $this->create_post( 'Annual Report' );
		$first_term_id = \ShadowTerms\API\get_term_id( $first_id );
		$article_id    = $this->create_article();

		wp_set_object_terms( $article_id, $first_term_id, 'example_connect' );

		$this->update_post( $second_id, array( 'post_status' => 'draft' ) );

		$this->assertSame( 'Annual Report', $this->term_name( $first_term_id ) );
		$this->assertSame( $first_term_id, \ShadowTerms\API\get_term_id( $first_id ) );
		$this->assertSame( array( $first_term_id ), $this->object_term_ids( $article_id ) );
		$this->assertSame( array(), array_map( 'intval', (array) get_post_meta( $second_id, 'example_connect_associated_posts', true ) ) );
	}

	/**
	 * Renaming a post to another post's title renames only its own term.
	 */
	public function test_renaming_to_another_posts_title_renames_only_its_own_term(): void {
		$report_id      = $this->create_post( 'Annual Report' );
		$budget_id      = $this->create_post( 'Budget' );
		$report_term_id = \ShadowTerms\API\get_term_id( $report_id );
		$budget_term_id = \ShadowTerms\API\get_term_id( $budget_id );

		$this->update_post( $budget_id, array( 'post_title' => 'Annual Report' ) );

		$this->assertSame( $report_term_id, \ShadowTerms\API\get_term_id( $report_id ) );
		$this->assertSame( $budget_term_id, \ShadowTerms\API\get_term_id( $budget_id ) );
		$this->assertSame( 'Annual Report', $this->term_name( $report_term_id ) );
		$this->assertSame( 'Annual Report', $this->term_name( $budget_term_id ) );
	}

	/**
	 * Deleting a post whose slug differs from its title deletes its term.
	 */
	public function test_deleting_a_post_with_a_slug_unlike_its_title_deletes_its_term(): void {
		$post_id = $this->create_post( 'Apple', 'draft', 'fuji-apple' );

		$this->update_post( $post_id, array( 'post_status' => 'publish' ) );

		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->assertNotSame( 0, $term_id );

		wp_delete_post( $post_id, true );

		$this->assertNull( get_term( $term_id, 'example_connect' ) );
	}

	/**
	 * Deleting a post whose slug WordPress gave a suffix deletes its term.
	 */
	public function test_deleting_a_post_with_a_suffixed_slug_deletes_its_term(): void {
		// A draft keeps a slug it is given, so the next post with that slug gets a suffix.
		$this->create_post( 'Banana draft', 'draft', 'banana' );

		$post_id = $this->create_post( 'Banana' );
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->assertSame( 'banana-2', get_post_field( 'post_name', $post_id ) );
		$this->assertNotSame( 0, $term_id );

		wp_delete_post( $post_id, true );

		$this->assertNull( get_term( $term_id, 'example_connect' ) );
	}

	/**
	 * A post keeps one term through a title that is cleared and then set again.
	 */
	public function test_clearing_and_setting_a_title_keeps_one_term(): void {
		$post_id    = $this->create_post( 'Cherry' );
		$term_id    = \ShadowTerms\API\get_term_id( $post_id );
		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $term_id, 'example_connect' );

		$this->update_post( $post_id, array( 'post_title' => '' ) );

		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( $post_id, \ShadowTerms\API\get_post_id( $term_id ) );
		$this->assertSame( 'Cherry', $this->term_name( $term_id ) );

		$this->update_post( $post_id, array( 'post_title' => 'Damson' ) );

		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( 'Damson', $this->term_name( $term_id ) );
		$this->assertSame( array(), $this->term_ids_named( 'Cherry' ) );
		$this->assertSame( array( $term_id ), $this->object_term_ids( $article_id ) );
	}

	/**
	 * Unpublishing, republishing, and deleting a post changes only its own term.
	 *
	 * Two posts share a title, one has a slug unlike its title, and one has an empty title.
	 *
	 * @dataProvider data_unpublished_status
	 *
	 * @param string $status The status the post leaves publish for.
	 */
	public function test_status_changes_touch_only_the_posts_own_term( string $status ): void {
		$apple_id = $this->create_post( 'Apple', 'draft', 'fuji-apple' );
		$this->update_post( $apple_id, array( 'post_status' => 'publish' ) );

		$cherry_id = $this->create_post( 'Cherry' );
		$this->update_post( $cherry_id, array( 'post_title' => '' ) );

		$titles     = array(
			$this->create_post( 'Annual Report' ) => 'Annual Report',
			$this->create_post( 'Annual Report' ) => 'Annual Report',
			$apple_id                             => 'Apple',
			$cherry_id                            => 'Cherry',
		);
		$post_ids   = array_keys( $titles );
		$article_id = $this->create_article();

		foreach ( $post_ids as $post_id ) {
			wp_set_object_terms( $article_id, \ShadowTerms\API\get_term_id( $post_id ), 'example_connect', true );
		}

		foreach ( $titles as $post_id => $title ) {
			$other_ids      = array_diff( $post_ids, array( $post_id ) );
			$other_term_ids = $this->term_ids_of( $other_ids );

			$this->update_post( $post_id, array( 'post_status' => $status ) );

			$this->assertSame( 0, \ShadowTerms\API\get_term_id( $post_id ) );
			$this->assertSame( $other_term_ids, $this->term_ids_of( $other_ids ) );
			$this->assertSame( $other_term_ids, $this->all_term_ids() );
			$this->assertEqualsCanonicalizing( $other_term_ids, $this->object_term_ids( $article_id ) );

			// A term needs a name, so the post with an empty title gets its title back as it is published.
			$this->update_post(
				$post_id,
				array(
					'post_status' => 'publish',
					'post_title'  => $title,
				)
			);

			$this->assertNotSame( 0, \ShadowTerms\API\get_term_id( $post_id ) );
			$this->assertSame( $other_term_ids, $this->term_ids_of( $other_ids ) );
			$this->assertSame( $this->term_ids_of( $post_ids ), $this->all_term_ids() );
			$this->assertEqualsCanonicalizing( $this->term_ids_of( $post_ids ), $this->object_term_ids( $article_id ) );
		}

		foreach ( $post_ids as $index => $post_id ) {
			$term_id        = \ShadowTerms\API\get_term_id( $post_id );
			$other_ids      = array_slice( $post_ids, $index + 1 );
			$other_term_ids = $this->term_ids_of( $other_ids );

			wp_delete_post( $post_id, true );

			$this->assertNull( get_term( $term_id, 'example_connect' ) );
			$this->assertSame( $other_term_ids, $this->all_term_ids() );
		}
	}

	/**
	 * Each of two terms with one name leads to its own post.
	 */
	public function test_post_lookup_tells_terms_with_one_name_apart(): void {
		$first_id  = $this->create_post( 'Annual Report' );
		$second_id = $this->create_post( 'Annual Report' );

		$this->assertSame( $first_id, \ShadowTerms\API\get_post_id( \ShadowTerms\API\get_term_id( $first_id ) ) );
		$this->assertSame( $second_id, \ShadowTerms\API\get_post_id( \ShadowTerms\API\get_term_id( $second_id ) ) );
	}

	/**
	 * A term from before 1.3.0 is found by name, and saving its post links them.
	 */
	public function test_legacy_term_is_linked_on_save(): void {
		$post_id = $this->create_legacy_post( 'Elm' );
		$term    = get_term_by( 'name', 'Elm', 'example_connect' );

		if ( ! $term ) {
			$this->fail( 'Expected a legacy term.' );
		}

		$this->assertSame( $term->term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( $post_id, \ShadowTerms\API\get_post_id( $term->term_id ) );

		$this->update_post( $post_id, array() );

		$this->assertSame( $term->term_id, absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) ) );
		$this->assertSame( $post_id, absint( get_term_meta( $term->term_id, '_shadow_terms_post_id', true ) ) );
		$this->assertSame( array( $term->term_id ), $this->term_ids_named( 'Elm' ) );
	}

	/**
	 * Two posts that shared a term before 1.3.0 each own a term once saved.
	 *
	 * The post with the old term's slug keeps the term and its associations, whichever post is saved first.
	 *
	 * @dataProvider data_save_order
	 *
	 * @param bool $first_saves_first Whether the first post created is saved first.
	 * @param bool $hierarchical      Whether the shadow taxonomy is hierarchical.
	 */
	public function test_legacy_shared_term_is_split_on_save( bool $first_saves_first, bool $hierarchical ): void {
		$this->set_hierarchical( $hierarchical );

		$first_id  = $this->create_legacy_post( 'Annual Report' );
		$second_id = $this->create_legacy_post( 'Annual Report' );
		$old_terms = $this->term_ids_named( 'Annual Report' );

		$this->assertCount( 1, $old_terms );
		$this->assertSame( 'annual-report', $this->term_slug( $old_terms[0] ) );
		$this->assertSame( 'annual-report-2', get_post_field( 'post_name', $second_id ) );

		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $old_terms[0], 'example_connect' );

		$this->update_post( $first_saves_first ? $first_id : $second_id, array() );
		$this->update_post( $first_saves_first ? $second_id : $first_id, array() );

		$second_term_id = \ShadowTerms\API\get_term_id( $second_id );

		$this->assertSame( $old_terms[0], \ShadowTerms\API\get_term_id( $first_id ) );
		$this->assertNotSame( 0, $second_term_id );
		$this->assertNotSame( $old_terms[0], $second_term_id );
		$this->assertSame( $first_id, \ShadowTerms\API\get_post_id( $old_terms[0] ) );
		$this->assertSame( $second_id, \ShadowTerms\API\get_post_id( $second_term_id ) );
		$this->assertSame( array( $old_terms[0] ), $this->object_term_ids( $article_id ) );
	}

	/**
	 * Two terms from before 1.3.0 with one name each stay with the post whose slug they have, whichever post is saved first.
	 *
	 * Versions before 1.3.0 renamed a term with its post, so a post renamed to another post's title left two terms with one name.
	 *
	 * @dataProvider data_save_order
	 *
	 * @param bool $first_saves_first Whether the post that kept its title is saved first.
	 * @param bool $hierarchical      Whether the shadow taxonomy is hierarchical.
	 */
	public function test_legacy_terms_with_one_name_stay_with_their_slugs( bool $first_saves_first, bool $hierarchical ): void {
		$this->set_hierarchical( $hierarchical );

		$report_id      = $this->create_legacy_post( 'Annual Report' );
		$budget_id      = $this->create_legacy_post( 'Budget' );
		$report_term_id = $this->term_ids_named( 'Annual Report' )[0];
		$budget_term_id = $this->term_ids_named( 'Budget' )[0];

		$this->update_legacy_post( $budget_id, array( 'post_title' => 'Annual Report' ) );
		wp_update_term( $budget_term_id, 'example_connect', array( 'name' => 'Annual Report' ) );

		$this->assertSame( 'budget', $this->term_slug( $budget_term_id ) );
		$this->assertCount( 2, $this->term_ids_named( 'Annual Report' ) );

		$this->update_post( $first_saves_first ? $report_id : $budget_id, array() );
		$this->update_post( $first_saves_first ? $budget_id : $report_id, array() );

		$this->assertSame( $report_term_id, \ShadowTerms\API\get_term_id( $report_id ) );
		$this->assertSame( $budget_term_id, \ShadowTerms\API\get_term_id( $budget_id ) );
		$this->assertCount( 2, $this->term_ids_named( 'Annual Report' ) );
	}

	/**
	 * A newly published post takes a term with its name and no link when the term has its slug or no other published post has the name.
	 *
	 * An import creates the terms before it inserts each published post.
	 *
	 * @dataProvider data_unlinked_term_and_new_post
	 *
	 * @param string $term_slug    The term's slug.
	 * @param string $other_slug   The slug of a published post with the name. Empty for none.
	 * @param bool   $stores_other Whether the term stores a post that does not link back.
	 * @param bool   $takes        Whether the new post takes the term.
	 */
	public function test_new_post_takes_a_term_with_no_link( string $term_slug, string $other_slug, bool $stores_other, bool $takes ): void {
		$term_id    = $this->create_unlinked_term( 'Acme', $term_slug );
		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $term_id, 'example_connect' );

		// An imported term keeps the post ID from the site it came from.
		if ( $stores_other ) {
			update_term_meta( $term_id, '_shadow_terms_post_id', $this->factory()->post->create( array( 'post_type' => 'page' ) ) );
		}

		$other_id = '' === $other_slug ? 0 : $this->create_legacy_post( 'Acme', $other_slug );
		$post_id  = $this->create_post( 'Acme' );

		$this->assertSame( array( $term_id ), $this->object_term_ids( $article_id ) );

		if ( $takes ) {
			$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
			$this->assertTrue( \ShadowTerms\Sync\is_linked( $post_id, $term_id ) );
			$this->assertSame( array( $term_id ), $this->term_ids_named( 'Acme' ) );

			return;
		}

		$this->assertNotSame( 0, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertNotSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $other_id ) );
	}

	/**
	 * A title cleared before 1.3.0 and set again after it finds the post's term.
	 */
	public function test_title_set_again_finds_a_legacy_term(): void {
		$post_id    = $this->create_legacy_post( 'Cherry' );
		$old_terms  = $this->term_ids_named( 'Cherry' );
		$article_id = $this->create_article();

		wp_set_object_terms( $article_id, $old_terms[0], 'example_connect' );

		// Versions before 1.3.0 left the term as it was when the title was cleared (#78).
		$this->update_legacy_post( $post_id, array( 'post_title' => '' ) );
		$this->update_post( $post_id, array( 'post_title' => 'Cherry' ) );

		$this->assertSame( $old_terms, $this->term_ids_named( 'Cherry' ) );
		$this->assertSame( $old_terms[0], \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertTrue( \ShadowTerms\Sync\is_linked( $post_id, $old_terms[0] ) );
		$this->assertSame( $old_terms, $this->object_term_ids( $article_id ) );
	}

	/**
	 * A post whose term was deleted gets a new term, and leaves a term from before 1.3.0 to the post with its slug.
	 */
	public function test_post_whose_term_was_deleted_leaves_a_legacy_term_alone(): void {
		$legacy_id = $this->create_legacy_post( 'Nectarine' );
		$old_terms = $this->term_ids_named( 'Nectarine' );
		$post_id   = $this->create_post( 'Nectarine' );

		wp_delete_term( \ShadowTerms\API\get_term_id( $post_id ), 'example_connect' );

		$this->update_post( $post_id, array() );

		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->assertSame( $old_terms[0], \ShadowTerms\API\get_term_id( $legacy_id ) );
		$this->assertNotSame( 0, $term_id );
		$this->assertNotSame( $old_terms[0], $term_id );
	}

	/**
	 * A post that stops being published leaves a term from before 1.3.0 to another published post with its name.
	 *
	 * @dataProvider data_legacy_twin_leaves
	 *
	 * @param bool   $slug_holder_leaves Whether the post with the term's slug leaves.
	 * @param string $then               The status the post leaves publish for, or `delete`.
	 */
	public function test_leaving_post_keeps_a_shared_legacy_term( bool $slug_holder_leaves, string $then ): void {
		$first_id   = $this->create_legacy_post( 'Annual Report' );
		$second_id  = $this->create_legacy_post( 'Annual Report' );
		$old_terms  = $this->term_ids_named( 'Annual Report' );
		$article_id = $this->create_article();

		$this->assertSame( 'annual-report', $this->term_slug( $old_terms[0] ) );

		wp_set_object_terms( $article_id, $old_terms[0], 'example_connect' );

		$leaving_id   = $slug_holder_leaves ? $first_id : $second_id;
		$remaining_id = $slug_holder_leaves ? $second_id : $first_id;

		if ( 'delete' === $then ) {
			wp_delete_post( $leaving_id, true );
		} else {
			$this->update_post( $leaving_id, array( 'post_status' => $then ) );
		}

		$this->assertSame( $old_terms, $this->term_ids_named( 'Annual Report' ) );
		$this->assertSame( $old_terms[0], \ShadowTerms\API\get_term_id( $remaining_id ) );
		$this->assertSame( $old_terms, $this->object_term_ids( $article_id ) );
		$this->assertSame( '', get_post_meta( $leaving_id, 'example_connect_associated_posts', true ) );
	}

	/**
	 * Deleting a published post with an empty title deletes its term.
	 *
	 * Only the link finds this term, and core deletes the post's half before `delete_post` fires.
	 */
	public function test_deleting_a_post_with_an_empty_title_deletes_its_term(): void {
		$post_id = $this->create_post( 'Cherry' );
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->update_post( $post_id, array( 'post_title' => '' ) );

		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );

		wp_delete_post( $post_id, true );

		$this->assertNull( get_term( $term_id, 'example_connect' ) );
	}

	/**
	 * A title emptied in the same save as a slug change leaves the term its name and gives it the slug.
	 */
	public function test_emptied_title_and_new_slug_keep_the_name_and_change_the_slug(): void {
		$post_id = $this->create_post( 'Cherry' );
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->update_post(
			$post_id,
			array(
				'post_title' => '',
				'post_name'  => 'morello',
			)
		);

		$this->assertSame( 'morello', get_post_field( 'post_name', $post_id ) );
		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( 'Cherry', $this->term_name( $term_id ) );
		$this->assertSame( 'morello', $this->term_slug( $term_id ) );
	}

	/**
	 * A term whose stored post does not link back leads to the post with its name.
	 *
	 * An imported term keeps the post ID from the site it came from.
	 */
	public function test_post_lookup_skips_a_stored_post_that_does_not_link_back(): void {
		$page_id   = $this->factory()->post->create( array( 'post_type' => 'page' ) );
		$post_id   = $this->create_legacy_post( 'Acme' );
		$old_terms = $this->term_ids_named( 'Acme' );

		update_term_meta( $old_terms[0], '_shadow_terms_post_id', $page_id );

		$this->assertSame( $post_id, \ShadowTerms\API\get_post_id( $old_terms[0] ) );
	}

	/**
	 * A term with no link leads to the oldest post with its name, past the site's posts_per_page, with a query for one post.
	 */
	public function test_post_lookup_by_name_reads_one_post_and_returns_the_oldest(): void {
		$post_ids = array();
		$sizes    = array();
		$last_day = 20 - (int) get_option( 'posts_per_page' );

		remove_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10 );

		// The post created first is the newest, so neither the newest nor the lowest ID is the oldest.
		for ( $day = 20; $day >= $last_day; $day-- ) {
			$post_ids[] = $this->factory()->post->create(
				array(
					'post_type'   => 'example',
					'post_title'  => 'Annual Report',
					'post_status' => 'publish',
					'post_date'   => "2020-01-{$day} 00:00:00",
				)
			);
		}

		add_action( 'wp_after_insert_post', 'ShadowTerms\Sync\sync_shadow_taxonomies', 10, 4 );

		$term_id = $this->create_unlinked_term( 'Annual Report', 'annual-report' );

		add_action(
			'pre_get_posts',
			static function ( WP_Query $query ) use ( &$sizes ): void {
				if ( 'example' === $query->get( 'post_type' ) ) {
					$sizes[] = $query->get( 'posts_per_page' );
				}
			}
		);

		$this->assertSame( end( $post_ids ), \ShadowTerms\API\get_post_id( $term_id ) );
		$this->assertSame( array( 1 ), $sizes );
	}

	/**
	 * A draft has no term, so deleting it leaves a published post's term with its title.
	 */
	public function test_deleting_a_draft_leaves_a_legacy_term_with_its_title(): void {
		$published_id = $this->create_legacy_post( 'Fig' );
		$term_id      = \ShadowTerms\API\get_term_id( $published_id );
		$draft_id     = $this->create_post( 'Fig', 'draft' );

		$this->assertSame( 0, \ShadowTerms\API\get_term_id( $draft_id ) );

		wp_delete_post( $draft_id, true );

		$this->assertSame( 'Fig', $this->term_name( $term_id ) );
	}

	/**
	 * The associate route links a term it creates for a published post.
	 */
	public function test_associate_route_links_the_term_it_creates(): void {
		$post_id    = $this->create_post( 'Acme' );
		$article_id = $this->create_article();

		wp_delete_term( \ShadowTerms\API\get_term_id( $post_id ), 'example_connect' );

		$this->assertSame( 200, $this->associate( $post_id, $article_id )->get_status() );

		$term_id = absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) );

		$this->assertNotSame( 0, $term_id );
		$this->assertSame( $post_id, absint( get_term_meta( $term_id, '_shadow_terms_post_id', true ) ) );
		$this->assertSame( array( $term_id ), $this->object_term_ids( $article_id ) );
	}

	/**
	 * The associate route gives a post's term when the term's name no longer matches the post's title.
	 */
	public function test_associate_route_finds_a_renamed_term(): void {
		$post_id    = $this->create_post( 'Acme' );
		$term_id    = \ShadowTerms\API\get_term_id( $post_id );
		$article_id = $this->create_article();

		wp_update_term( $term_id, 'example_connect', array( 'name' => 'Acme Corporation' ) );

		$this->assertSame( 200, $this->associate( $post_id, $article_id )->get_status() );
		$this->assertSame( array( $term_id ), $this->object_term_ids( $article_id ) );
		$this->assertSame( array(), $this->term_ids_named( 'Acme' ) );
	}

	/**
	 * A stored ID that names no term of the shadow taxonomy, or no post, is not used.
	 *
	 * @dataProvider data_bad_stored_id
	 *
	 * @param int|string|null $value The stored value. Null for the ID of the default category.
	 */
	public function test_bad_stored_ids_are_not_used( $value ): void {
		$post_id     = $this->create_post( 'Acme' );
		$category_id = (int) get_option( 'default_category' );

		// get_post( 0 ) returns the global post.
		$GLOBALS['post'] = get_post( $this->create_article() );

		wp_delete_term( \ShadowTerms\API\get_term_id( $post_id ), 'example_connect' );
		update_post_meta( $post_id, '_shadow_terms_term_id', $value ?? $category_id );

		$this->assertSame( 0, \ShadowTerms\API\get_term_id( $post_id ) );

		$this->update_post( $post_id, array() );

		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->assertSame( 'Acme', $this->term_name( $term_id ) );

		$this->update_post( $post_id, array( 'post_status' => 'draft' ) );

		$this->assertNull( get_term( $term_id, 'example_connect' ) );
		$this->assertInstanceOf( WP_Term::class, get_term( $category_id, 'category' ) );

		if ( null !== $value ) {
			$this->update_post( $post_id, array( 'post_status' => 'publish' ) );

			$term_id = \ShadowTerms\API\get_term_id( $post_id );

			update_term_meta( $term_id, '_shadow_terms_post_id', $value );

			$this->assertSame( $post_id, \ShadowTerms\API\get_post_id( $term_id ) );
		}

		$this->assertTrue( is_protected_meta( '_shadow_terms_term_id', 'post' ) );
		$this->assertTrue( is_protected_meta( '_shadow_terms_post_id', 'term' ) );
	}

	/**
	 * Asserts that a post still has its term, with the term's name, slug, and associations.
	 *
	 * @param int $post_id    The post ID.
	 * @param int $term_id    The ID of the post's term.
	 * @param int $article_id The ID of a post associated with the term.
	 */
	private function assert_keeps_term( int $post_id, int $term_id, int $article_id ): void {
		$term = get_term( $term_id, 'example_connect' );

		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( $post_id, \ShadowTerms\API\get_post_id( $term_id ) );
		$this->assertSame( 'Acme', $term instanceof WP_Term ? $term->name : '' );
		$this->assertSame( 'acme', $term instanceof WP_Term ? $term->slug : '' );
		$this->assertSame( array( $term_id ), $this->object_term_ids( $article_id ) );
	}

	/**
	 * A post that has a copy of another post's link gets its own term, and never changes the other post's.
	 *
	 * A plugin that copies a post copies its post meta, the link included.
	 *
	 * @dataProvider data_copied_link
	 *
	 * @param string $copy_status The copy's status when the link is copied onto it.
	 * @param bool   $save        Whether the copy is saved as published after the link is copied.
	 * @param string $then        The status the copy leaves publish for, or `delete`.
	 */
	public function test_copied_link_does_not_reach_the_original_term( string $copy_status, bool $save, string $then ): void {
		$original_id = $this->create_post( 'Acme' );
		$term_id     = \ShadowTerms\API\get_term_id( $original_id );
		$article_id  = $this->create_article();

		wp_set_object_terms( $article_id, $term_id, 'example_connect' );

		$copy_id = $this->create_post( 'Acme', $copy_status );

		update_post_meta( $copy_id, '_shadow_terms_term_id', $term_id );

		if ( $save ) {
			$this->update_post( $copy_id, array( 'post_status' => 'publish' ) );
		}

		$copy_term_id = \ShadowTerms\API\get_term_id( $copy_id );

		$this->assertNotSame( 0, $copy_term_id );
		$this->assertNotSame( $term_id, $copy_term_id );
		$this->assert_keeps_term( $original_id, $term_id, $article_id );

		// Until the copy is saved, its half of the link names the original's term, so its own term has no owner.
		if ( $save ) {
			$this->assertSame( $copy_id, \ShadowTerms\API\get_post_id( $copy_term_id ) );
		}

		if ( 'delete' === $then ) {
			wp_delete_post( $copy_id, true );
		} else {
			$this->update_post( $copy_id, array( 'post_status' => $then ) );
		}

		$this->assertNull( get_term( $copy_term_id, 'example_connect' ) );
		$this->assert_keeps_term( $original_id, $term_id, $article_id );
	}

	/**
	 * A post whose term lost its half of the link finds the term by its title, and saving links them again.
	 */
	public function test_link_with_no_term_half_is_restored_on_save(): void {
		$post_id = $this->create_post( 'Elm' );
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		delete_term_meta( $term_id, '_shadow_terms_post_id' );

		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );

		$this->update_post( $post_id, array() );

		$this->assertSame( $term_id, absint( get_post_meta( $post_id, '_shadow_terms_term_id', true ) ) );
		$this->assertSame( $post_id, absint( get_term_meta( $term_id, '_shadow_terms_post_id', true ) ) );
		$this->assertSame( array( $term_id ), $this->term_ids_named( 'Elm' ) );
	}

	/**
	 * A title change renames the term when another term holds the post's new slug.
	 */
	public function test_rename_onto_a_slug_another_term_holds_renames_the_term(): void {
		// Before 1.3.0, a term's slug came from its post's title.
		$apple_id = $this->create_legacy_post( 'Apple', 'fuji-apple' );
		$apple    = get_term_by( 'slug', 'apple', 'example_connect' );

		if ( ! $apple ) {
			$this->fail( 'Expected a legacy term at the slug apple.' );
		}

		$post_id = $this->create_post( 'Banana' );
		$term_id = \ShadowTerms\API\get_term_id( $post_id );

		$this->update_post(
			$post_id,
			array(
				'post_title' => 'Green Apple',
				'post_name'  => 'apple',
			)
		);

		$term = get_term( $term_id, 'example_connect' );

		$this->assertSame( 'apple', get_post_field( 'post_name', $post_id ) );
		$this->assertSame( $term_id, \ShadowTerms\API\get_term_id( $post_id ) );
		$this->assertSame( 'Green Apple', $term instanceof WP_Term ? $term->name : '' );
		$this->assertSame( 'banana', $term instanceof WP_Term ? $term->slug : '' );
		$this->assertSame( $apple->term_id, \ShadowTerms\API\get_term_id( $apple_id ) );
		$this->assertSame( 'Apple', $this->term_name( $apple->term_id ) );
	}
}
