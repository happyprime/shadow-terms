/**
 * Checks Shadow Terms on the running dev site with real HTTP requests.
 *
 * PHPUnit registers the shadow taxonomies once, logged out, and dispatches REST
 * requests inside one PHP process. It cannot show who is logged in when `init`
 * runs, and that decides whether a private post type's shadow taxonomy is in
 * the REST API. This script asks the site as a visitor and as each role, by
 * login cookie with a REST nonce (as the block editor does) and by application
 * password (as an API client does).
 *
 * Start the site with `npm run env:start`. The users and passwords come from
 * `.dev/seed.php`. Set VERIFY_URL to check a site on another address.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE_URL = (process.env.VERIFY_URL || 'http://localhost:8940').replace(
	/\/$/,
	''
);

// Local-only passwords set by .dev/seed.php.
const LOGIN_PASSWORD = 'password';
const APP_PASSWORD = 'LocalOnlyVerifyPassword';

const LOGINS = {
	subscriber: 'subscriber',
	contributor: 'contributor',
	author: 'author',
	editor: 'editor',
	administrator: 'admin',
};

const EDITING_ROLES = ['contributor', 'author', 'editor', 'administrator'];

// The published contact .dev/seed.php creates. Contacts are not public.
const PRIVATE_TERM = 'Jane Doe';

const NO_SUCH_POST = 999999999;

const APP_PASSWORD_BUG =
	'known bug: init runs before core accepts the application password';

const AUTH_NAMES = {
	cookie: 'cookie',
	'no-nonce': 'cookie without nonce',
	app: 'application password',
};

/**
 * Names a role and how it signs in.
 *
 * @param {string} role A role, or `visitor`.
 * @param {string} auth `cookie`, `no-nonce`, or `app`.
 * @returns {string} The name.
 */
export function who(role, auth) {
	return 'visitor' === role ? 'visitor' : `${role} by ${AUTH_NAMES[auth]}`;
}

/**
 * Returns the role whose post counts as another user's post for a role.
 *
 * @param {string} role The role.
 * @returns {string} The other role.
 */
export function otherRole(role) {
	return 'administrator' === role ? 'editor' : 'administrator';
}

/**
 * Turns a title of letters, digits, and spaces into the slug core gives it.
 *
 * @param {string} title The title.
 * @returns {string} The slug.
 */
export function slugify(title) {
	return title.toLowerCase().trim().replace(/\s+/g, '-');
}

/**
 * Describes a taxonomy's entry in a `/wp/v2/taxonomies` response.
 *
 * @param {object|null} body     The response body.
 * @param {string}      taxonomy The taxonomy.
 * @returns {string} The description.
 */
export function describeTaxonomy(body, taxonomy) {
	const entry = body?.[taxonomy];

	if (!entry) {
		return 'not listed';
	}

	const types = entry.types?.includes('post')
		? 'post'
		: (entry.types ?? []).join(' ');

	return `listed for ${types}, show_ui ${entry.visibility?.show_ui}`;
}

/**
 * Describes the term links of a post fetched with `context=edit`.
 *
 * The block editor shows a taxonomy panel when the assign link is present, and
 * its "Add new" button only when the create link is present.
 *
 * @param {object|null} body     The response body.
 * @param {string}      taxonomy The taxonomy.
 * @returns {string} The description.
 */
export function describeActions(body, taxonomy) {
	const links = body?._links ?? {};
	const assign =
		`wp:action-assign-${taxonomy}` in links ? 'present' : 'missing';
	const create =
		`wp:action-create-${taxonomy}` in links ? 'present' : 'missing';

	return `assign link ${assign}, create link ${create}`;
}

/**
 * Lists the term names in a response, sorted.
 *
 * @param {Array|null} body The response body.
 * @returns {string} The names, or `no terms`.
 */
export function describeNames(body) {
	const names = Array.isArray(body)
		? body.map((term) => term.name).sort()
		: [];

	return names.length ? names.join(', ') : 'no terms';
}

/**
 * Says whether a post in a response holds a term.
 *
 * @param {object|null} body     The response body.
 * @param {string}      taxonomy The taxonomy.
 * @param {number}      termId   The term ID.
 * @returns {string} `term assigned`, or the post's terms in the taxonomy.
 */
export function describeAssigned(body, taxonomy, termId) {
	return body?.[taxonomy]?.includes(termId)
		? 'term assigned'
		: `terms ${JSON.stringify(body?.[taxonomy])}`;
}

/**
 * Builds a GET request.
 *
 * @param {string} path The REST path.
 * @returns {object} The request.
 */
function get(path) {
	return { method: 'GET', path };
}

/**
 * Builds a POST request.
 *
 * @param {string} path The REST path.
 * @param {object} body The JSON body.
 * @returns {object} The request.
 */
function post(path, body) {
	return { method: 'POST', path, body };
}

/**
 * Builds a request to the associate route.
 *
 * @param {object} body The JSON body.
 * @returns {object} The request.
 */
function associate(body) {
	return post('/shadow-terms/v1/associate', body);
}

/**
 * Builds the checks for what the block editor's taxonomy panel reads for a post.
 *
 * @returns {object[]} The checks.
 */
function panelChecks() {
	const checks = [
		{
			name: 'panel: subscriber by cookie, taxonomies for post in edit context',
			as: ['subscriber', 'cookie'],
			request: () => get('/wp/v2/taxonomies?type=post&context=edit'),
			expect: { status: 403, code: 'rest_cannot_view' },
		},
		{
			name: 'panel: visitor, organization_connect terms',
			as: ['visitor'],
			request: (f) =>
				get(
					`/wp/v2/organization_connect?include=${f.terms.acme}&_fields=id,name,parent&context=view`
				),
			expect: { status: 200, shows: (f) => f.titles.acme },
			read: describeNames,
		},
	];

	for (const role of EDITING_ROLES) {
		checks.push(
			{
				name: `panel: ${who(role, 'cookie')}, organization_connect in the taxonomies for post`,
				as: [role, 'cookie'],
				request: () => get('/wp/v2/taxonomies?type=post&context=edit'),
				expect: { status: 200, shows: 'listed for post, show_ui true' },
				read: (body) => describeTaxonomy(body, 'organization_connect'),
			},
			{
				name: `panel: ${who(role, 'cookie')}, organization_connect links on own post`,
				as: [role, 'cookie'],
				request: (f) =>
					get(`/wp/v2/posts/${f.posts[role]}?context=edit`),
				expect: {
					status: 200,
					shows: 'assign link present, create link missing',
				},
				read: (body) => describeActions(body, 'organization_connect'),
			},
			{
				name: `panel: ${who(role, 'cookie')}, organization_connect terms`,
				as: [role, 'cookie'],
				request: (f) =>
					get(
						`/wp/v2/organization_connect?include=${f.terms.acme}&_fields=id,name,parent&context=view`
					),
				expect: { status: 200, shows: (f) => f.titles.acme },
				read: describeNames,
			},
			{
				name: `panel: ${who(role, 'cookie')}, cannot create an organization_connect term by hand`,
				as: [role, 'cookie'],
				request: (f) =>
					post('/wp/v2/organization_connect', {
						name: `${f.titles.acme} by hand`,
					}),
				expect: { status: 403, code: 'rest_cannot_create' },
			},
			{
				name: `panel: ${who(role, 'cookie')}, assigns an organization_connect term through own post`,
				as: [role, 'cookie'],
				request: (f) =>
					post(`/wp/v2/posts/${f.posts[role]}`, {
						organization_connect: [f.terms.acme],
					}),
				expect: { status: 200, shows: 'term assigned' },
				read: (body, f) =>
					describeAssigned(
						body,
						'organization_connect',
						f.terms.acme
					),
			}
		);
	}

	return checks;
}

// Each role's answer on the associate route. Subscribers cannot have posts.
const ASSOCIATE_MATRIX = [
	['subscriber', 'other', 403],
	['contributor', 'own', 200],
	['contributor', 'other', 403],
	['author', 'own', 200],
	['author', 'other', 403],
	['editor', 'own', 200],
	['editor', 'other', 200],
	['administrator', 'own', 200],
	['administrator', 'other', 200],
];

// The panel checks give each role's post the Acme term, so a call with Acme
// finds its term on the post whatever the route did. Each way of signing in,
// with own or another user's post, gets an organization whose term no post
// holds yet.
const ASSOCIATE_ORGS = ['cookie own', 'cookie other', 'app own', 'app other'];

const ASSOCIATED = {
	expect: { status: 200, shows: 'success true' },
	read: (body) => `success ${body?.success}`,
};

/**
 * Calls the associate route and describes its answer.
 *
 * @param {Client} client           The client.
 * @param {number} postId           The post whose shadow term is assigned.
 * @param {number} associatedPostId The post that receives the term.
 * @returns {Promise<string>} The description, `200, success true` when the route reports success.
 */
async function sendAssociate(client, postId, associatedPostId) {
	const response = await client.send('POST', '/shadow-terms/v1/associate', {
		postId,
		associatedPostId,
	});

	return describeGot(ASSOCIATED, response, {});
}

/**
 * Reads a post back to see whether it holds an organization_connect term.
 *
 * @param {Client} client The client.
 * @param {number} postId The post.
 * @param {number} termId The term ID.
 * @returns {Promise<string>} The description from `describeAssigned()`.
 */
async function readTerm(client, postId, termId) {
	const response = await ok(
		client.send('GET', `/wp/v2/posts/${postId}?context=edit`)
	);

	return describeAssigned(response.body, 'organization_connect', termId);
}

/**
 * Builds the checks for the associate route.
 *
 * `success: true` must mean the term is on the post, so a call expected to
 * succeed reads the post back.
 *
 * @returns {object[]} The checks.
 */
function associateChecks() {
	const reported = describeExpected(ASSOCIATED.expect, {});
	const forbidden = { status: 403, code: 'rest_forbidden' };
	const checks = [];

	for (const auth of ['cookie', 'app']) {
		for (const [role, whose, status] of ASSOCIATE_MATRIX) {
			const name = `associate: ${who(role, auth)}, ${'own' === whose ? 'own post' : "another user's post"}`;
			const target = (f) =>
				f.posts['own' === whose ? role : otherRole(role)];
			const org = `${auth} ${whose}`;

			if (200 !== status) {
				checks.push({
					name,
					as: [role, auth],
					request: (f) =>
						associate({
							postId: f.orgs.acme,
							associatedPostId: target(f),
						}),
					expect: forbidden,
				});
				continue;
			}

			checks.push({
				name,
				as: [role, auth],
				async run(client, f) {
					const got = await sendAssociate(
						client,
						f.orgs[org],
						target(f)
					);

					return {
						expected: `${reported}, term assigned`,
						got:
							reported === got
								? `${got}, ${await readTerm(client, target(f), f.terms[org])}`
								: got,
					};
				},
			});
		}
	}

	checks.push(
		{
			name: 'associate: editor by cookie, no postId',
			as: ['editor', 'cookie'],
			request: (f) => associate({ associatedPostId: f.posts.editor }),
			expect: { status: 400, code: 'rest_missing_callback_param' },
		},
		{
			name: 'associate: editor by cookie, postId that is not a number',
			as: ['editor', 'cookie'],
			request: (f) =>
				associate({ postId: 'acme', associatedPostId: f.posts.editor }),
			expect: { status: 400, code: 'rest_invalid_param' },
		},
		{
			name: 'associate: contributor by cookie, organization is a draft they cannot read',
			as: ['contributor', 'cookie'],
			request: (f) =>
				associate({
					postId: f.orgs.draft,
					associatedPostId: f.posts.contributor,
				}),
			expect: forbidden,
		},
		{
			name: 'associate: author by cookie, organization is a draft they cannot read',
			as: ['author', 'cookie'],
			request: (f) =>
				associate({
					postId: f.orgs.draft,
					associatedPostId: f.posts.author,
				}),
			expect: forbidden,
		},
		{
			name: "associate: editor by cookie, organization is another user's draft",
			as: ['editor', 'cookie'],
			// A draft has no term. The route stores the post, and publishing
			// gives it the term. This publishes the draft, so it runs after
			// the checks that need a draft.
			async run(client, f) {
				const expected = `${reported}, term assigned after publish`;
				const got = await sendAssociate(
					client,
					f.orgs.draft,
					f.posts.editor
				);

				if (reported !== got) {
					return { expected, got };
				}

				await ok(
					client.send('POST', `/wp/v2/organization/${f.orgs.draft}`, {
						status: 'publish',
					})
				);

				const term = await findTerm(
					client,
					'organization_connect',
					f.titles.draft
				);
				const held = term
					? await readTerm(client, f.posts.editor, term.id)
					: 'no term';

				return { expected, got: `${got}, ${held} after publish` };
			},
		},
		{
			name: 'associate: editor by cookie, organization does not exist',
			as: ['editor', 'cookie'],
			request: (f) =>
				associate({
					postId: NO_SUCH_POST,
					associatedPostId: f.posts.editor,
				}),
			expect: forbidden,
		},
		{
			name: 'associate: editor by cookie, postId is a post, whose type has no shadow taxonomy',
			as: ['editor', 'cookie'],
			request: (f) =>
				associate({
					postId: f.posts.append,
					associatedPostId: f.posts.editor,
				}),
			expect: { status: 400, code: 'shadow_terms_no_taxonomy' },
		},
		{
			name: 'associate: editor by cookie, associated post is an organization, whose type is not connected',
			as: ['editor', 'cookie'],
			request: (f) =>
				associate({
					postId: f.orgs.acme,
					associatedPostId: f.orgs.globex,
				}),
			expect: { status: 400, code: 'shadow_terms_not_connected' },
		},
		{
			name: 'associate: editor by cookie, organization is published with no title, so it has no term',
			as: ['editor', 'cookie'],
			async run(client, f) {
				const path = `/wp/v2/organization/${f.orgs.untitled}`;

				await ok(
					client.send('POST', path, { title: '', status: 'publish' })
				);

				const response = await client.send(
					'POST',
					'/shadow-terms/v1/associate',
					{
						postId: f.orgs.untitled,
						associatedPostId: f.posts.editor,
					}
				);

				return {
					expected: '409 shadow_terms_no_term',
					got: statusOf(response),
				};
			},
		},
		{
			name: 'associate: visitor',
			as: ['visitor'],
			request: (f) =>
				associate({
					postId: f.orgs.acme,
					associatedPostId: f.posts.editor,
				}),
			expect: { status: 401, code: 'rest_forbidden' },
		},
		{
			name: "associate: editor by cookie, keeps the post's other organization terms",
			as: ['editor', 'cookie'],
			async run(client, f) {
				const postId = f.posts.append;

				await ok(
					client.send('POST', '/shadow-terms/v1/associate', {
						postId: f.orgs.acme,
						associatedPostId: postId,
					})
				);
				await ok(
					client.send('POST', '/shadow-terms/v1/associate', {
						postId: f.orgs.globex,
						associatedPostId: postId,
					})
				);

				const response = await ok(
					client.send('GET', `/wp/v2/posts/${postId}?context=edit`)
				);
				const names = (response.body.organization_connect ?? []).map(
					(id) => f.termNames[id] ?? `term ${id}`
				);

				return {
					expected: [f.titles.acme, f.titles.globex]
						.sort()
						.join(', '),
					got: names.sort().join(', ') || 'no terms',
				};
			},
		}
	);

	return checks;
}

/**
 * Builds the checks for the shadow terms of contacts, a post type that is not
 * publicly queryable and not in the REST API.
 *
 * @returns {object[]} The checks.
 */
function privateTermChecks() {
	const listed = { status: 200, shows: PRIVATE_TERM };
	const checks = [
		{
			name: 'private: visitor, contact_connect terms',
			as: ['visitor'],
			request: () => get('/wp/v2/contact_connect'),
			expect: { status: 404, code: 'rest_no_route' },
		},
		{
			name: 'private: visitor, contact_connect in the taxonomies for post',
			as: ['visitor'],
			request: () => get('/wp/v2/taxonomies?type=post'),
			expect: { status: 200, shows: 'not listed' },
			read: (body) => describeTaxonomy(body, 'contact_connect'),
		},
		{
			name: 'private: subscriber by cookie, contact_connect terms',
			as: ['subscriber', 'cookie'],
			request: () => get('/wp/v2/contact_connect'),
			expect: { status: 403, code: 'rest_forbidden' },
		},
		{
			name: 'private: subscriber by cookie, one contact_connect term',
			as: ['subscriber', 'cookie'],
			request: (f) => get(`/wp/v2/contact_connect/${f.terms.contact}`),
			expect: { status: 403, code: 'rest_forbidden' },
		},
	];

	for (const role of EDITING_ROLES) {
		checks.push({
			name: `private: ${who(role, 'cookie')}, contact_connect terms`,
			as: [role, 'cookie'],
			request: () => get('/wp/v2/contact_connect?context=view'),
			expect: listed,
			read: describeNames,
		});
	}

	checks.push(
		{
			name: 'private: author by cookie without nonce, contact_connect terms',
			as: ['author', 'no-nonce'],
			request: () => get('/wp/v2/contact_connect'),
			expect: { status: 401, code: 'rest_forbidden' },
		},
		{
			name: 'private: author by cookie, contact_connect in the taxonomies for post',
			as: ['author', 'cookie'],
			request: () => get('/wp/v2/taxonomies?type=post&context=edit'),
			expect: { status: 200, shows: 'listed for post, show_ui true' },
			read: (body) => describeTaxonomy(body, 'contact_connect'),
		},
		{
			name: 'private: author by cookie, contact_connect links on own post',
			as: ['author', 'cookie'],
			request: (f) => get(`/wp/v2/posts/${f.posts.author}?context=edit`),
			expect: {
				status: 200,
				shows: 'assign link present, create link missing',
			},
			read: (body) => describeActions(body, 'contact_connect'),
		},
		{
			name: 'private: author by cookie, assigns a contact_connect term through own post',
			as: ['author', 'cookie'],
			request: (f) =>
				post(`/wp/v2/posts/${f.posts.author}`, {
					contact_connect: [f.terms.contact],
				}),
			expect: { status: 200, shows: 'term assigned' },
			read: (body, f) =>
				describeAssigned(body, 'contact_connect', f.terms.contact),
		}
	);

	return checks;
}

/**
 * Builds the checks that only an application password can show.
 *
 * @returns {object[]} The checks.
 */
function applicationPasswordChecks() {
	const checks = Object.entries(LOGINS).map(([role, login]) => ({
		name: `application password: ${role}, users/me`,
		as: [role, 'app'],
		request: () => get('/wp/v2/users/me?context=edit'),
		expect: { status: 200, shows: `user ${login}` },
		read: (body) => `user ${body?.username}`,
	}));

	checks.push(
		{
			name: 'application password: author, organization_connect in the taxonomies for post',
			as: ['author', 'app'],
			request: () => get('/wp/v2/taxonomies?type=post&context=edit'),
			expect: { status: 200, shows: 'listed for post, show_ui true' },
			read: (body) => describeTaxonomy(body, 'organization_connect'),
		},
		{
			name: 'application password: author, contact_connect in the taxonomies for post',
			as: ['author', 'app'],
			request: () => get('/wp/v2/taxonomies?type=post&context=edit'),
			expect: { status: 200, shows: 'listed for post, show_ui true' },
			read: (body) => describeTaxonomy(body, 'contact_connect'),
			known: { got: '200, not listed', why: APP_PASSWORD_BUG },
		},
		{
			name: 'application password: author, contact_connect terms',
			as: ['author', 'app'],
			request: () => get('/wp/v2/contact_connect?context=view'),
			expect: { status: 200, shows: PRIVATE_TERM },
			read: describeNames,
			known: { got: '404 rest_no_route', why: APP_PASSWORD_BUG },
		},
		{
			name: 'application password: author, assigns a contact_connect term through own post',
			as: ['author', 'app'],
			request: (f) =>
				post(`/wp/v2/posts/${f.posts.author}`, {
					contact_connect: [f.terms.contact],
				}),
			expect: { status: 200, shows: 'term assigned' },
			read: (body, f) =>
				describeAssigned(body, 'contact_connect', f.terms.contact),
			known: { got: '200, terms undefined', why: APP_PASSWORD_BUG },
		}
	);

	return checks;
}

/**
 * Builds the checks that take one organization through publish, rename, a
 * new slug, unpublish, republish, and delete. Each check builds on the one
 * before.
 *
 * @returns {object[]} The checks.
 */
function lifeOfATermChecks() {
	const as = ['editor', 'cookie'];
	const path = (f) => `/wp/v2/organization/${f.orgs.life}`;

	return [
		{
			name: 'life of a term: editor by cookie, publishing creates the term',
			as,
			async run(client, f) {
				await ok(client.send('POST', path(f), { status: 'publish' }));

				const term = await findTerm(
					client,
					'organization_connect',
					f.titles.life
				);
				f.life.termId = term?.id;

				return {
					expected: `term "${f.titles.life}"`,
					got: term ? `term "${term.name}"` : 'no term',
				};
			},
		},
		{
			name: 'life of a term: editor by cookie, renaming keeps the term ID',
			as,
			async run(client, f) {
				// The slug stays, so the republished term's slug differs from its name when it is deleted.
				await ok(
					client.send('POST', path(f), { title: f.titles.renamed })
				);

				const response = await client.send(
					'GET',
					`/wp/v2/organization_connect/${f.life.termId}`
				);

				return {
					expected: `term ${f.life.termId} "${f.titles.renamed}"`,
					got:
						200 === response.status
							? `term ${response.body.id} "${response.body.name}"`
							: statusOf(response),
				};
			},
		},
		{
			name: "life of a term: editor by cookie, a new slug moves the term's slug and keeps its ID",
			as,
			async run(client, f) {
				// Unlike the title, so the republished term's slug still differs from its name when it is deleted.
				const slug = slugify(`${f.titles.life} moved`);

				await ok(client.send('POST', path(f), { slug }));

				const response = await client.send(
					'GET',
					`/wp/v2/organization_connect/${f.life.termId}`
				);

				return {
					expected: `term ${f.life.termId} slug ${slug}`,
					got:
						200 === response.status
							? `term ${response.body.id} slug ${response.body.slug}`
							: statusOf(response),
				};
			},
		},
		{
			name: 'life of a term: editor by cookie, unpublishing removes the term',
			as,
			async run(client, f) {
				await ok(
					client.send('POST', `/wp/v2/posts/${f.posts.life}`, {
						organization_connect: [f.life.termId],
					})
				);
				await ok(client.send('POST', path(f), { status: 'draft' }));

				const response = await client.send(
					'GET',
					`/wp/v2/organization_connect/${f.life.termId}`
				);

				return {
					expected: '404 rest_term_invalid',
					got: statusOf(response),
				};
			},
		},
		{
			name: 'life of a term: editor by cookie, republishing restores the association',
			as,
			async run(client, f) {
				await ok(client.send('POST', path(f), { status: 'publish' }));

				return {
					expected: f.titles.renamed,
					got: await organizationNames(client, f.posts.life),
				};
			},
		},
		{
			name: 'life of a term: editor by cookie, deleting removes the term',
			as,
			async run(client, f) {
				await ok(client.send('DELETE', `${path(f)}?force=true`));

				const term = await findTerm(
					client,
					'organization_connect',
					f.titles.renamed
				);

				return {
					expected: 'no term',
					got: term ? `term ${term.id} "${term.name}"` : 'no term',
				};
			},
		},
	];
}

/**
 * Builds the checks that each organization keeps its own term when another
 * has its title, when its slug differs from its title, and when its title is
 * emptied. Each check builds on the one before.
 *
 * @returns {object[]} The checks.
 */
function ownTermChecks() {
	const as = ['editor', 'cookie'];
	const update = (client, id, body) =>
		ok(client.send('POST', `/wp/v2/organization/${id}`, body));
	const describeTerm = (response) =>
		200 === response.status
			? `term ${response.body.id} "${response.body.name}"`
			: statusOf(response);

	return [
		{
			name: 'own term: editor by cookie, publishing two organizations with one title creates two terms',
			as,
			async run(client, f) {
				await update(client, f.orgs.twin, { status: 'publish' });
				await update(client, f.orgs.otherTwin, { status: 'publish' });

				const terms = await findTerms(
					client,
					'organization_connect',
					f.titles.twin
				);

				return { expected: '2 terms', got: `${terms.length} terms` };
			},
		},
		{
			name: 'own term: editor by cookie, each organization with one title associates its own term',
			as,
			async run(client, f) {
				for (const id of [f.orgs.twin, f.orgs.otherTwin]) {
					await ok(
						client.send('POST', '/shadow-terms/v1/associate', {
							postId: id,
							associatedPostId: f.posts.twins,
						})
					);
				}

				return {
					expected: `${f.titles.twin}, ${f.titles.twin}`,
					got: await organizationNames(client, f.posts.twins),
				};
			},
		},
		{
			name: "own term: editor by cookie, unpublishing one organization keeps the other's term",
			as,
			async run(client, f) {
				await update(client, f.orgs.otherTwin, { status: 'draft' });

				return {
					expected: f.titles.twin,
					got: await organizationNames(client, f.posts.twins),
				};
			},
		},
		{
			name: 'own term: editor by cookie, deleting an organization whose slug differs from its title removes its term',
			as,
			async run(client, f) {
				await update(client, f.orgs.apple, { status: 'publish' });

				const published = await findTerm(
					client,
					'organization_connect',
					f.titles.apple
				);

				if (!published) {
					throw new Error(
						`publishing "${f.titles.apple}" created no term`
					);
				}

				await ok(
					client.send(
						'DELETE',
						`/wp/v2/organization/${f.orgs.apple}?force=true`
					)
				);

				const term = await findTerm(
					client,
					'organization_connect',
					f.titles.apple
				);

				return {
					expected: 'no term',
					got: term ? `term ${term.id} "${term.name}"` : 'no term',
				};
			},
		},
		{
			name: 'own term: editor by cookie, emptying the title keeps the term and its name',
			as,
			async run(client, f) {
				await update(client, f.orgs.cherry, { status: 'publish' });

				const term = await findTerm(
					client,
					'organization_connect',
					f.titles.cherry
				);

				if (!term) {
					throw new Error(
						`publishing "${f.titles.cherry}" created no term`
					);
				}

				f.cherryTermId = term.id;

				await update(client, f.orgs.cherry, { title: '' });

				return {
					expected: `term ${term.id} "${f.titles.cherry}"`,
					got: describeTerm(
						await client.send(
							'GET',
							`/wp/v2/organization_connect/${term.id}`
						)
					),
				};
			},
		},
		{
			name: 'own term: editor by cookie, a title set after an empty one renames the same term',
			as,
			async run(client, f) {
				await update(client, f.orgs.cherry, { title: f.titles.damson });

				return {
					expected: `term ${f.cherryTermId} "${f.titles.damson}"`,
					got: describeTerm(
						await client.send(
							'GET',
							`/wp/v2/organization_connect/${f.cherryTermId}`
						)
					),
				};
			},
		},
	];
}

/**
 * Builds every check, in the order they run.
 *
 * @returns {object[]} The checks.
 */
export function buildChecks() {
	return [
		...panelChecks(),
		...associateChecks(),
		...privateTermChecks(),
		...applicationPasswordChecks(),
		...lifeOfATermChecks(),
		...ownTermChecks(),
	];
}

/**
 * Describes what a request check expects.
 *
 * @param {object} expect   The check's expectation.
 * @param {object} fixtures The run's content.
 * @returns {string} The description.
 */
export function describeExpected(expect, fixtures) {
	const shows =
		'function' === typeof expect.shows
			? expect.shows(fixtures)
			: expect.shows;
	const status = expect.code
		? `${expect.status} ${expect.code}`
		: `${expect.status}`;

	return undefined === shows ? status : `${status}, ${shows}`;
}

/**
 * Describes what a request check got, in the terms of its expectation.
 *
 * @param {object} check    The check.
 * @param {object} response The response from `send()`.
 * @param {object} fixtures The run's content.
 * @returns {string} The description.
 */
export function describeGot(check, response, fixtures) {
	const status = statusOf(response);

	if (
		undefined === check.expect.shows ||
		response.status !== check.expect.status
	) {
		return status;
	}

	if (undefined === response.body) {
		return `${status}, not JSON: ${response.text.slice(0, 80)}`;
	}

	return `${status}, ${check.read(response.body, fixtures)}`;
}

/**
 * Describes a response's status and REST error code.
 *
 * @param {object} response The response from `send()`.
 * @returns {string} The description.
 */
export function statusOf(response) {
	return response.code
		? `${response.status} ${response.code}`
		: `${response.status}`;
}

/**
 * Builds the result of a check.
 *
 * A check's `known` mark names the wrong answer a known bug gives, `got`, and
 * the bug, `why`. The result keeps the bug when the check got that answer or
 * passed. Any other wrong answer is a failure.
 *
 * @param {object} check    The check.
 * @param {string} expected What it expected.
 * @param {string} got      What it got.
 * @returns {object} The result.
 */
export function result(check, expected, got) {
	const pass = expected === got;

	return {
		name: check.name,
		expected,
		got,
		pass,
		known: pass || got === check.known?.got ? check.known?.why : undefined,
	};
}

/**
 * Formats a result as the line it prints.
 *
 * A known failure prints KNOWN and does not change the exit code. A marked
 * check that passes prints a note, because its mark is out of date.
 *
 * @param {object} res A result.
 * @returns {string} The line.
 */
export function formatResult(res) {
	const detail = `${res.name}: expected ${res.expected}; got ${res.got}`;

	if (res.pass && res.known) {
		return `PASS  ${detail}\n      note: this known failure passes now. Remove its known mark in bin/verify.mjs.`;
	}

	if (res.pass) {
		return `PASS  ${detail}`;
	}

	return res.known ? `KNOWN ${detail} (${res.known})` : `FAIL  ${detail}`;
}

/**
 * Counts the results and picks the exit code.
 *
 * @param {object[]} results The results.
 * @returns {{text: string, exitCode: number}} The summary line and exit code.
 */
export function summarize(results) {
	const passed = results.filter((res) => res.pass).length;
	const known = results.filter((res) => !res.pass && res.known).length;
	const failed = results.length - passed - known;

	return {
		text: `${results.length} checks: ${passed} passed, ${failed} failed, ${known} known failures.`,
		exitCode: failed > 0 ? 1 : 0,
	};
}

/**
 * Builds a Cookie header from a response's Set-Cookie headers.
 *
 * @param {string[]} setCookies The Set-Cookie header values.
 * @returns {string} The Cookie header.
 */
export function cookieHeader(setCookies) {
	const cookies = new Map();

	for (const setCookie of setCookies) {
		const pair = setCookie.split(';')[0];
		const name = pair.slice(0, pair.indexOf('='));
		cookies.set(name, pair);
	}

	return [...cookies.values()].join('; ');
}

/**
 * Splits debug.log text into entries. A stack trace stays with its error.
 *
 * @param {string} text The log text.
 * @returns {string[]} The entries.
 */
export function logEntries(text) {
	const entries = [];

	for (const line of text.split('\n')) {
		if ('' === line.trim()) {
			continue;
		}

		if (/^\[[^\]]+\] /.test(line) || 0 === entries.length) {
			entries.push(line);
		} else {
			entries[entries.length - 1] += `\n${line}`;
		}
	}

	return entries;
}

/**
 * Picks the PHP errors, warnings, notices, and deprecations that name a file
 * of this plugin or its demo mu-plugin.
 *
 * @param {string[]} entries The log entries.
 * @returns {string[]} The entries.
 */
export function pluginErrors(entries) {
	const php =
		/^\[[^\]]+\] PHP (Fatal error|Parse error|Recoverable fatal error|Warning|Notice|Deprecated):/;
	const file =
		/wp-content\/(plugins\/shadow-terms\/|mu-plugins\/shadow-terms-demo\.php)/;

	return entries.filter((entry) => php.test(entry) && file.test(entry));
}

/**
 * Writes the note on the new debug.log entries that `pluginErrors()` leaves out.
 *
 * A `_doing_it_wrong()` notice the plugin causes names
 * `wp-includes/functions.php`, not the plugin, so the note shows the first
 * five entries. A stack trace is cut, so each takes one line.
 *
 * @param {string[]} entries The entries.
 * @returns {string} The note.
 */
export function noteOtherEntries(entries) {
	return [
		`note: ${entries.length} other new entries in debug.log. Read them with npm run env:cli -- tail -n 50 wp-content/debug.log.`,
		...entries.slice(0, 5).map((entry) => entry.split('\n')[0]),
	]
		.map((line) => `      ${line}`)
		.join('\n');
}

/**
 * Sends REST requests to the site as one user.
 */
class Client {
	/**
	 * @param {string} baseUrl The site's address.
	 * @param {object} headers Headers that sign the user in.
	 */
	constructor(baseUrl, headers) {
		this.baseUrl = baseUrl;
		this.headers = headers;
	}

	/**
	 * Sends a REST request.
	 *
	 * @param {string} method The HTTP method.
	 * @param {string} path   The REST path, with its query string.
	 * @param {object} [body] The JSON body.
	 * @returns {Promise<{request: string, status: number, code: string, body: *, text: string}>} The response.
	 */
	async send(method, path, body) {
		// The block editor sends this Accept header. WordPress keeps PHP errors out of JSON responses for it.
		const headers = {
			accept: 'application/json, */*;q=0.1',
			...this.headers,
		};
		const init = { method, headers, redirect: 'manual' };

		if (undefined !== body) {
			headers['content-type'] = 'application/json';
			init.body = JSON.stringify(body);
		}

		const response = await fetch(`${this.baseUrl}/wp-json${path}`, init);
		const text = await response.text();
		let json;

		try {
			json = JSON.parse(text);
		} catch {
			json = undefined;
		}

		const code =
			response.status >= 400 && 'string' === typeof json?.code
				? json.code
				: '';

		return {
			request: `${method} ${path}`,
			status: response.status,
			code,
			body: json,
			text,
		};
	}
}

/**
 * Signs users in and keeps one client for each role and way of signing in.
 */
class Site {
	/**
	 * @param {string} baseUrl The site's address.
	 */
	constructor(baseUrl) {
		this.baseUrl = baseUrl;
		this.clients = new Map();
		this.logins = new Map();
	}

	/**
	 * Returns a client for a role and a way of signing in.
	 *
	 * @param {string} role   A role, or `visitor`.
	 * @param {string} [auth] `cookie`, `no-nonce`, or `app`.
	 * @returns {Promise<Client>} The client.
	 */
	async client(role, auth) {
		const key = `${role} ${auth}`;

		if (!this.clients.has(key)) {
			this.clients.set(
				key,
				new Client(this.baseUrl, await this.headers(role, auth))
			);
		}

		return this.clients.get(key);
	}

	/**
	 * Returns the headers that sign a role in.
	 *
	 * @param {string} role   A role, or `visitor`.
	 * @param {string} [auth] `cookie`, `no-nonce`, or `app`.
	 * @returns {Promise<object>} The headers.
	 */
	async headers(role, auth) {
		if ('visitor' === role) {
			return {};
		}

		const login = LOGINS[role];

		if ('app' === auth) {
			return {
				authorization: `Basic ${Buffer.from(`${login}:${APP_PASSWORD}`).toString('base64')}`,
			};
		}

		const { cookie, nonce } = await this.logIn(login);

		return 'no-nonce' === auth
			? { cookie }
			: { cookie, 'x-wp-nonce': nonce };
	}

	/**
	 * Logs a user in through wp-login.php and gets a REST nonce, as a browser does.
	 *
	 * @param {string} login The user's login.
	 * @returns {Promise<{cookie: string, nonce: string}>} The Cookie header and the nonce.
	 */
	async logIn(login) {
		if (this.logins.has(login)) {
			return this.logins.get(login);
		}

		const response = await fetch(`${this.baseUrl}/wp-login.php`, {
			method: 'POST',
			redirect: 'manual',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				cookie: 'wordpress_test_cookie=WP%20Cookie%20check',
			},
			body: new URLSearchParams({
				log: login,
				pwd: LOGIN_PASSWORD,
				testcookie: '1',
			}),
		});

		const cookie = cookieHeader(response.headers.getSetCookie());

		if (!cookie.includes('wordpress_logged_in_')) {
			throw new Error(
				`could not log in as ${login}. Run npm run env:seed.`
			);
		}

		const nonceResponse = await fetch(
			`${this.baseUrl}/wp-admin/admin-ajax.php?action=rest-nonce`,
			{ headers: { cookie } }
		);
		const nonce = (await nonceResponse.text()).trim();

		if (!/^[0-9a-f]{10}$/.test(nonce)) {
			throw new Error(
				`could not get a REST nonce for ${login}: ${nonceResponse.status} ${nonce.slice(0, 40)}`
			);
		}

		this.logins.set(login, { cookie, nonce });

		return { cookie, nonce };
	}

	/**
	 * Reads wp-content/debug.log over HTTP.
	 *
	 * @returns {Promise<Buffer|null>} The log, an empty buffer when there is none, or null when it cannot be read.
	 */
	async readLog() {
		const response = await fetch(`${this.baseUrl}/wp-content/debug.log`, {
			headers: { 'cache-control': 'no-cache' },
		});

		if (404 === response.status) {
			return Buffer.alloc(0);
		}

		return 200 === response.status
			? Buffer.from(await response.arrayBuffer())
			: null;
	}
}

/**
 * Throws unless a response is a success.
 *
 * @param {Promise<object>} pending A response from `send()`.
 * @returns {Promise<object>} The response.
 */
async function ok(pending) {
	const response = await pending;

	if (response.status < 200 || response.status > 299) {
		throw new Error(`${response.request} returned ${statusOf(response)}`);
	}

	return response;
}

/**
 * Finds the terms with an exact name.
 *
 * @param {Client} client   The client.
 * @param {string} taxonomy The taxonomy.
 * @param {string} name     The term name.
 * @returns {Promise<object[]>} The terms.
 */
async function findTerms(client, taxonomy, name) {
	const response = await ok(
		client.send(
			'GET',
			`/wp/v2/${taxonomy}?search=${encodeURIComponent(name)}&per_page=100`
		)
	);

	return response.body.filter((term) => term.name === name);
}

/**
 * Finds a term by its exact name.
 *
 * @param {Client} client   The client.
 * @param {string} taxonomy The taxonomy.
 * @param {string} name     The term name.
 * @returns {Promise<object|undefined>} The term.
 */
async function findTerm(client, taxonomy, name) {
	return (await findTerms(client, taxonomy, name))[0];
}

/**
 * Lists the names of a post's organization_connect terms.
 *
 * @param {Client} client The client.
 * @param {number} postId The post ID.
 * @returns {Promise<string>} The names, sorted, or `no terms`.
 */
async function organizationNames(client, postId) {
	const response = await ok(
		client.send('GET', `/wp/v2/posts/${postId}?context=edit`)
	);
	const ids = response.body.organization_connect ?? [];

	if (!ids.length) {
		return describeNames([]);
	}

	const terms = await ok(
		client.send(
			'GET',
			`/wp/v2/organization_connect?include=${ids.join(',')}`
		)
	);

	return describeNames(terms.body);
}

/**
 * Creates a post through the REST API and records it for removal.
 *
 * @param {Site}   site       The site.
 * @param {object} fixtures   The run's content.
 * @param {string} role       The role that creates the post.
 * @param {string} type       The REST base of the post type.
 * @param {string} title      The title.
 * @param {string} status     The status.
 * @param {object} [fields]   Other fields of the post, such as `slug`.
 * @returns {Promise<number>} The post ID.
 */
async function createPost(site, fixtures, role, type, title, status, fields) {
	const client = await site.client(role, 'cookie');
	const response = await client.send('POST', `/wp/v2/${type}`, {
		...fields,
		title,
		status,
	});

	if (201 !== response.status) {
		throw new Error(
			`${role} could not create ${type} "${title}": ${statusOf(response)}`
		);
	}

	fixtures.created.push({ type, id: response.body.id });

	return response.body.id;
}

/**
 * Creates the run's content. Every title starts with the run's marker.
 *
 * @param {Site}   site     The site.
 * @param {object} fixtures The run's content, filled in here.
 */
async function createFixtures(site, fixtures) {
	const title = (name) => `Verify ${fixtures.run} ${name}`;
	const titles = {
		acme: title('Acme'),
		globex: title('Globex'),
		draft: title('Draft'),
		life: title('Lifecycle'),
		renamed: title('Renamed'),
		twin: title('Twin'),
		apple: title('Apple'),
		fuji: title('Fuji Apple'),
		cherry: title('Cherry'),
		damson: title('Damson'),
		untitled: title('Untitled'),
	};
	const published = ['acme', 'globex', ...ASSOCIATE_ORGS];

	for (const key of ASSOCIATE_ORGS) {
		titles[key] = title(`Associate ${key}`);
	}

	Object.assign(fixtures, {
		titles,
		orgs: {},
		posts: {},
		terms: {},
		termNames: {},
		life: {},
	});

	for (const name of published) {
		fixtures.orgs[name] = await createPost(
			site,
			fixtures,
			'administrator',
			'organization',
			titles[name],
			'publish'
		);
	}

	fixtures.orgs.draft = await createPost(
		site,
		fixtures,
		'administrator',
		'organization',
		titles.draft,
		'draft'
	);
	fixtures.orgs.life = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.life,
		'draft'
	);
	fixtures.orgs.twin = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.twin,
		'draft'
	);
	fixtures.orgs.otherTwin = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.twin,
		'draft'
	);
	fixtures.orgs.apple = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.apple,
		'draft',
		{ slug: slugify(titles.fuji) }
	);
	// Core refuses a post with no title, content, or excerpt.
	fixtures.orgs.cherry = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.cherry,
		'draft',
		{ content: 'Content that lets the title be empty.' }
	);
	fixtures.orgs.untitled = await createPost(
		site,
		fixtures,
		'editor',
		'organization',
		titles.untitled,
		'draft',
		{ content: 'Content that lets the title be empty.' }
	);

	for (const role of EDITING_ROLES) {
		// Contributors cannot publish.
		const status = 'contributor' === role ? 'draft' : 'publish';
		fixtures.posts[role] = await createPost(
			site,
			fixtures,
			role,
			'posts',
			title(`${role} post`),
			status
		);
	}

	fixtures.posts.append = await createPost(
		site,
		fixtures,
		'editor',
		'posts',
		title('Append post'),
		'publish'
	);
	fixtures.posts.life = await createPost(
		site,
		fixtures,
		'editor',
		'posts',
		title('Lifecycle post'),
		'publish'
	);
	fixtures.posts.twins = await createPost(
		site,
		fixtures,
		'editor',
		'posts',
		title('Twins post'),
		'publish'
	);

	const admin = await site.client('administrator', 'cookie');

	for (const name of published) {
		const term = await findTerm(
			admin,
			'organization_connect',
			titles[name]
		);

		if (!term) {
			throw new Error(
				`publishing "${titles[name]}" created no organization_connect term`
			);
		}

		fixtures.terms[name] = term.id;
		fixtures.termNames[term.id] = term.name;
	}

	const contact = await findTerm(admin, 'contact_connect', PRIVATE_TERM);

	if (!contact) {
		throw new Error(
			`no contact_connect term "${PRIVATE_TERM}". Run npm run env:seed.`
		);
	}

	fixtures.terms.contact = contact.id;
}

/**
 * Deletes the run's content and checks that its terms went with it.
 *
 * @param {Site}   site     The site.
 * @param {object} fixtures The run's content.
 * @returns {Promise<object[]>} The results.
 */
async function cleanUp(site, fixtures) {
	const results = [];
	const admin = await site.client('administrator', 'cookie');

	for (const { type, id } of fixtures.created.reverse()) {
		const response = await admin.send(
			'DELETE',
			`/wp/v2/${type}/${id}?force=true`
		);

		// Some checks delete their organization already.
		if (
			200 !== response.status &&
			'rest_post_invalid_id' !== response.code
		) {
			results.push(
				result(
					{ name: `cleanup: delete ${type} ${id}` },
					'200',
					statusOf(response)
				)
			);
		}
	}

	const leftover = await admin.send(
		'GET',
		`/wp/v2/organization_connect?search=${encodeURIComponent(`Verify ${fixtures.run} `)}&per_page=100`
	);
	const check = {
		name: "cleanup: the run's organization_connect terms are gone",
		expect: { status: 200, shows: 'no terms' },
		read: describeNames,
	};

	results.push(
		result(
			check,
			describeExpected(check.expect, fixtures),
			describeGot(check, leftover, fixtures)
		)
	);

	return results;
}

/**
 * Checks the lines added to debug.log since a byte offset.
 *
 * @param {Site}   site  The site.
 * @param {number} start The log's size in bytes before the run.
 * @returns {Promise<{result: object, others: string[]}>} The result and the other new entries.
 */
async function checkLog(site, start) {
	const check = {
		name: 'php: no errors, warnings, notices, or deprecations from the plugin in debug.log',
	};
	const log = await site.readLog();

	if (null === log) {
		return {
			result: result(
				check,
				'no plugin errors',
				'debug.log could not be read over HTTP'
			),
			others: [],
		};
	}

	// A smaller log was cleared during the run, so all of it is new.
	const added = log.length >= start ? log.subarray(start) : log;
	const entries = logEntries(added.toString('utf8'));
	const errors = pluginErrors(entries);
	const got = errors.length
		? `${errors.length}, first: ${errors[0].split('\n')[0]}`
		: 'no plugin errors';

	return {
		result: result(check, 'no plugin errors', got),
		others: entries.filter((entry) => !errors.includes(entry)),
	};
}

/**
 * Runs one check and returns its result.
 *
 * @param {Site}   site     The site.
 * @param {object} check    The check.
 * @param {object} fixtures The run's content.
 * @returns {Promise<object>} The result.
 */
export async function runCheck(site, check, fixtures) {
	try {
		const client = await site.client(...check.as);

		if (check.run) {
			const { expected, got } = await check.run(client, fixtures);

			return result(check, expected, got);
		}

		const request = check.request(fixtures);
		const response = await client.send(
			request.method,
			request.path,
			request.body
		);

		return result(
			check,
			describeExpected(check.expect, fixtures),
			describeGot(check, response, fixtures)
		);
	} catch (error) {
		const expected = check.run
			? 'each step to succeed'
			: describeExpected(check.expect, fixtures);

		return result(check, expected, `error: ${error.message}`);
	}
}

/**
 * Runs every check against the site and prints the results.
 */
async function main() {
	const site = new Site(BASE_URL);
	const fixtures = {
		run: Math.random().toString(36).slice(2, 8),
		created: [],
	};
	const results = [];
	const report = (res) => {
		results.push(res);
		console.log(formatResult(res));
	};

	try {
		await fetch(`${BASE_URL}/wp-json/`);
	} catch {
		console.log(
			`FAIL  site: expected ${BASE_URL} to answer; got no answer. Start it with npm run env:start.`
		);
		process.exitCode = 1;
		return;
	}

	console.log(`Checking ${BASE_URL}, run ${fixtures.run}.\n`);

	const log = await site.readLog();
	const logStart = log ? log.length : 0;

	try {
		await createFixtures(site, fixtures);

		for (const check of buildChecks()) {
			report(await runCheck(site, check, fixtures));
		}
	} catch (error) {
		report(
			result(
				{ name: "setup: create the run's content" },
				'content created',
				`error: ${error.message}`
			)
		);
	} finally {
		try {
			for (const res of await cleanUp(site, fixtures)) {
				report(res);
			}
		} catch (error) {
			report(
				result(
					{ name: "cleanup: delete the run's content" },
					'content deleted',
					`error: ${error.message}`
				)
			);
		}
	}

	const { result: logResult, others } = await checkLog(site, logStart);
	report(logResult);

	if (others.length) {
		console.log(noteOtherEntries(others));
	}

	const summary = summarize(results);
	console.log(`\n${summary.text}`);
	process.exitCode = summary.exitCode;
}

/**
 * Says whether Node runs this file as its main script.
 *
 * `import.meta.main` needs Node 24.2. On an older Node it is undefined, and
 * the script would check nothing and exit 0. `process.argv[1]` keeps a
 * symlink in its path, such as macOS's `/tmp`, and `import.meta.url` does
 * not, so both are resolved.
 *
 * @returns {boolean} Whether this file is the main script.
 */
function isMain() {
	try {
		return (
			realpathSync(process.argv[1]) ===
			realpathSync(fileURLToPath(import.meta.url))
		);
	} catch {
		return false;
	}
}

if (isMain()) {
	await main();
}
