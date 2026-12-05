// The nightly floor workflow reads the floor from plugin.php, `npm run test:php:floor`
// reads it from .wp-env.floor.json, and wordpress.org reads it from readme.txt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL( '../', import.meta.url );
const read = ( file ) => readFileSync( new URL( file, root ), 'utf8' );

/**
 * Reads a header field from a plugin header or readme.
 *
 * @param {string} text  The file's text.
 * @param {string} field The field name.
 * @return {string|undefined} The value.
 */
function header( text, field ) {
	return text.match( new RegExp( `^(?: \\* )?${ field }:\\s*(\\S+)\\s*$`, 'm' ) )?.[ 1 ];
}

const plugin = read( 'plugin.php' );
const readme = read( 'readme.txt' );
const env = JSON.parse( read( '.wp-env.floor.json' ) );

test( '.wp-env.floor.json runs the PHP version in the plugin header', () => {
	assert.ok( header( plugin, 'Requires PHP' ), 'plugin.php has no Requires PHP' );
	assert.equal( env.phpVersion, header( plugin, 'Requires PHP' ) );
} );

test( '.wp-env.floor.json runs the WordPress version in the plugin header', () => {
	assert.ok( header( plugin, 'Requires at least' ), 'plugin.php has no Requires at least' );
	assert.equal( env.core.match( /wordpress-([\d.]+)\.zip$/ )?.[ 1 ], header( plugin, 'Requires at least' ) );
} );

test( 'readme.txt states the same floor as the plugin header', () => {
	assert.equal( header( readme, 'Requires PHP' ), header( plugin, 'Requires PHP' ) );
	assert.equal( header( readme, 'Requires at least' ), header( plugin, 'Requires at least' ) );
} );
