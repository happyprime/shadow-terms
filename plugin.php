<?php
/**
 * Plugin Name:  Shadow Terms
 * Description:  Use terms from generated taxonomies to associate related content.
 * Version:      1.2.3
 * Plugin URI:   https://github.com/happyprime/shadow-terms/
 * Author:       Happy Prime
 * Author URI:   https://happyprime.co
 * License:      GPLv2 or later
 * License URI:  https://www.gnu.org/licenses/old-licenses/gpl-2.0.html
 * Text Domain:  shadow-terms
 * Requires at least: 5.9
 * Requires PHP: 7.4
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * @package shadow-terms
 */

namespace ShadowTerms;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/includes/api.php';
require_once __DIR__ . '/includes/sync.php';
require_once __DIR__ . '/includes/class-terms-controller.php';
require_once __DIR__ . '/includes/taxonomy.php';

if ( defined( 'WP_CLI' ) && WP_CLI ) {
	require_once __DIR__ . '/includes/class-cli-command.php';
}
