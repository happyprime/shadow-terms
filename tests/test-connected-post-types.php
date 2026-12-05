<?php
/**
 * Class TestConnectedPostTypes
 *
 * Tests which post types a shadow taxonomy connects to for each form of support.
 *
 * @package shadow-terms
 */

/**
 * Test each form of shadow-terms support.
 *
 * The notice fires once per post type per request, so each test uses its own post type.
 */
class TestConnectedPostTypes extends WP_UnitTestCase {

	/**
	 * The post types a test registers.
	 *
	 * @var string[]
	 */
	private $post_types = array();

	/**
	 * Removes the post types a test registered and their shadow taxonomies.
	 */
	public function tear_down(): void {
		foreach ( $this->post_types as $post_type ) {
			unregister_taxonomy( $post_type . '_connect' );
			unregister_post_type( $post_type );
		}

		parent::tear_down();
	}

	/**
	 * Registers a post type.
	 *
	 * @param lowercase-string&non-empty-string $post_type The post type.
	 * @param array<string, mixed>              $args      Arguments for register_post_type().
	 */
	private function register_post_type( string $post_type, array $args = array() ): void {
		$this->post_types[] = $post_type;

		register_post_type( $post_type, array_merge( array( 'label' => $post_type ), $args ) );
	}

	/**
	 * Registers every shadow taxonomy, as `init` does, and returns the post types one connects to.
	 *
	 * @param string $post_type The post type whose shadow taxonomy to read.
	 * @return string[] The connected post types.
	 */
	private function register_shadow_taxonomy( string $post_type ): array {
		\ShadowTerms\Taxonomy\register();

		$taxonomy = get_taxonomy( $post_type . '_connect' );

		if ( ! $taxonomy ) {
			$this->fail( "Expected the {$post_type}_connect taxonomy." );
		}

		return $taxonomy->object_type;
	}

	/**
	 * Provides arguments to add_post_type_support() that name post types.
	 *
	 * @return array<string, array{lowercase-string&non-empty-string, mixed[], string[]}> The post type, the arguments after the feature, and the post types they connect.
	 */
	public static function data_support_that_names_post_types(): array {
		return array(
			'an array'        => array( 'st-array', array( array( 'post', 'page' ) ), array( 'post', 'page' ) ),
			'one string'      => array( 'st-string', array( 'post' ), array( 'post' ) ),
			'several strings' => array( 'st-strings', array( 'post', 'page' ), array( 'post', 'page' ) ),
		);
	}

	/**
	 * Support that names post types connects the shadow taxonomy to them.
	 *
	 * @dataProvider data_support_that_names_post_types
	 *
	 * @param lowercase-string&non-empty-string $post_type The post type.
	 * @param mixed[]                           $support   The arguments to add_post_type_support() after the feature.
	 * @param string[]                          $expected  The post types the shadow taxonomy connects to.
	 */
	public function test_support_that_names_post_types_connects_them( string $post_type, array $support, array $expected ): void {
		$this->register_post_type( $post_type );
		add_post_type_support( $post_type, 'shadow-terms', ...$support );

		$this->assertSame( $expected, $this->register_shadow_taxonomy( $post_type ) );
	}

	/**
	 * The supports key of register_post_type() connects the post types it names.
	 */
	public function test_supports_key_that_names_post_types_connects_them(): void {
		$this->register_post_type(
			'st-supports',
			array(
				'supports' => array(
					'title',
					'shadow-terms' => array( 'post', 'page' ),
				),
			)
		);

		$this->assertSame( array( 'post', 'page' ), $this->register_shadow_taxonomy( 'st-supports' ) );
	}

	/**
	 * Provides arguments to add_post_type_support() that name no post types.
	 *
	 * @return array<string, array{lowercase-string&non-empty-string, mixed[]}> The post type and the arguments after the feature.
	 */
	public static function data_support_that_names_no_post_types(): array {
		return array(
			'no argument'    => array( 'st-flat', array() ),
			'an empty array' => array( 'st-empty', array( array() ) ),
			'a number'       => array( 'st-number', array( 42 ) ),
		);
	}

	/**
	 * Support that names no post types connects none and tells the developer.
	 *
	 * @dataProvider data_support_that_names_no_post_types
	 *
	 * @param lowercase-string&non-empty-string $post_type The post type.
	 * @param mixed[]                           $support   The arguments to add_post_type_support() after the feature.
	 */
	public function test_support_that_names_no_post_types_gives_notice( string $post_type, array $support ): void {
		$this->setExpectedIncorrectUsage( 'add_post_type_support()' );

		$this->register_post_type( $post_type );
		add_post_type_support( $post_type, 'shadow-terms', ...$support );

		$this->assertSame( array(), $this->register_shadow_taxonomy( $post_type ) );
	}

	/**
	 * The supports key of register_post_type() with no post types connects none and tells the developer.
	 */
	public function test_supports_key_that_names_no_post_types_gives_notice(): void {
		$this->setExpectedIncorrectUsage( 'add_post_type_support()' );

		$this->register_post_type( 'st-supports-flat', array( 'supports' => array( 'title', 'shadow-terms' ) ) );

		$this->assertSame( array(), $this->register_shadow_taxonomy( 'st-supports-flat' ) );
	}

	/**
	 * The notice fires once per post type, however often the post types are read.
	 */
	public function test_notice_fires_once_per_post_type(): void {
		$this->setExpectedIncorrectUsage( 'add_post_type_support()' );

		$count = 0;

		add_action(
			'doing_it_wrong_run',
			static function ( string $function_name ) use ( &$count ): void {
				if ( 'add_post_type_support()' === $function_name ) {
					++$count;
				}
			}
		);

		add_post_type_support( 'st-once', 'shadow-terms' );
		add_post_type_support( 'st-twice', 'shadow-terms' );

		\ShadowTerms\API\get_connected_post_types( 'st-once' );
		\ShadowTerms\API\get_connected_post_types( 'st-once' );
		\ShadowTerms\API\get_connected_post_types( 'st-twice' );
		\ShadowTerms\API\get_connected_post_types( 'st-twice' );

		remove_post_type_support( 'st-once', 'shadow-terms' );
		remove_post_type_support( 'st-twice', 'shadow-terms' );

		$this->assertSame( 2, $count );
	}

	/**
	 * A post type without support connects to nothing and gives no notice.
	 */
	public function test_post_type_without_support_gives_no_notice(): void {
		$this->assertSame( array(), \ShadowTerms\API\get_connected_post_types( 'page' ) );
	}

	/**
	 * A name that is not yet a post type is kept, so a post type registered later is connected.
	 */
	public function test_name_registered_later_is_connected(): void {
		$this->register_post_type( 'st-early' );
		add_post_type_support( 'st-early', 'shadow-terms', 'st-late' );

		$this->assertSame( array( 'st-late' ), $this->register_shadow_taxonomy( 'st-early' ) );

		$this->register_post_type( 'st-late' );

		$this->assertTrue( is_object_in_taxonomy( 'st-late', 'st-early_connect' ) );
	}
}
