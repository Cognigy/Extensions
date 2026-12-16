import { createHash } from "crypto";
import { createKnowledgeConnector, IKnowledge } from "@cognigy/extension-tools";

import { chunkText, decodeHtmlEntities, normalizePlainText, sanitizeDescriptionLabel, stripHtml } from "../helpers/text";
import { IZohoDeskConnection } from "../helpers/types";
import { integerInRange, optionalBoolean, optionalText, requiredText } from "../helpers/validation";
import { resolveZohoOrganization, zohoDeskRequest } from "../helpers/zohoDeskClient";

const DEFAULT_SOURCE_PREFIX = "Zoho Desk";
// Scheduled syncs can append a suffix to the stored name. Reserve 20 characters for it.
const MAX_SOURCE_NAME = 180;
const MAX_SOURCE_DESCRIPTION = 200;
const MAX_SOURCE_TAGS = 50;
const DEFAULT_MAX_ARTICLES = 50;
const DEFAULT_MAX_CHUNK_CHARACTERS = 2000;
const MIN_MAX_ARTICLES = 1;
const MAX_MAX_ARTICLES = 500;
const MIN_CHUNK_CHARACTERS = 500;
const MAX_CHUNK_CHARACTERS = 2000;
const LEGACY_MAX_CHUNK_CHARACTERS = 3000;
const ARTICLE_PAGE_SIZE = 50;
const ROOT_CATEGORY_PAGE_SIZE = 700;
const MAX_ROOT_CATEGORY_PAGES = 20;
const DEFAULT_PERMISSION = "ALL";
const SOURCE_PATTERN = /^zohoDesk:v2:([a-f0-9]{24}):(ALL|REGISTEREDUSERS|AGENTS):[a-f0-9]{24}:article:[A-Za-z0-9][A-Za-z0-9_-]*$/;
const DEFAULT_TAGS = [
	"zoho-desk",
	"articles"
];

type ZohoId = string;

interface IZohoTranslation {
	name?: string;
	description?: string | null;
	id?: string;
	locale?: string;
	categoryId?: string;
	permalink?: string;
}

export interface IZohoKnowledgeCategory {
	id?: ZohoId;
	name?: string;
	description?: string | null;
	rootCategoryId?: ZohoId;
	parentCategoryId?: ZohoId;
	locale?: string;
	translations?: IZohoTranslation[];
	children?: IZohoKnowledgeCategory[];
}

interface IZohoArticleListItem {
	id?: ZohoId;
	title?: string;
	summary?: string;
	categoryId?: ZohoId;
	rootCategoryId?: ZohoId;
	latestPublishedVersion?: string | null;
	latestVersion?: string | null;
	translationId?: string;
	modifiedTime?: string;
	status?: string;
	permission?: string;
	locale?: string;
	category?: {
		id?: string;
		name?: string;
		locale?: string;
	};
}

interface IZohoArticleDetail extends IZohoArticleListItem {
	answer?: string;
	articleNumber?: string;
	portalUrl?: string;
	webUrl?: string;
}

interface IResolvedScope {
	scopeKey: string;
	scopeLabel: string;
	rootCategoryId?: ZohoId;
	rootCategoryName?: string;
	selectedCategoryId?: ZohoId;
	selectedCategoryName?: string;
	categoryIds: ZohoId[];
	categoryParents?: Map<string, string>;
	treeHash?: string;
	exhaustive: boolean;
}

interface IArticleCandidate {
	item: IZohoArticleListItem;
	listedUnder: string[];
}

interface IListArticlesResult {
	articles: IArticleCandidate[];
	truncated: boolean;
	listingHash: string;
}

const fields = [
	{
		key: "connection",
		label: "Zoho Desk Connection",
		type: "connection",
		params: {
			connectionType: "zoho-desk-oauth",
			required: true
		}
	},
	{
		key: "knowledgeSourcePrefix",
		label: "Knowledge Source Prefix",
		type: "text",
		defaultValue: DEFAULT_SOURCE_PREFIX,
		description: "Prefix used for Cognigy Knowledge Source names."
	},
	{
		key: "rootCategoryName",
		label: "Root Category Name",
		type: "text",
		description: "Enter the name of the root category, such as Support. Leave Root Category ID blank to select by name."
	},
	{
		key: "categoryPath",
		label: "Category Path",
		type: "text",
		description: "Enter a path relative to the root, such as Getting Started / Agents. Leave both Category Path and Category ID blank to select the root category."
	},
	{
		key: "rootCategoryId",
		label: "Root Category ID",
		type: "text",
		description: "If provided, this ID takes precedence over Root Category Name. Clear it to select the root by name."
	},
	{
		key: "categoryId",
		label: "Category ID",
		type: "text",
		description: "If provided, this ID takes precedence over Category Path. Clear it to select a category by path."
	},
	{
		key: "includeChildCategories",
		label: "Include Child Categories",
		type: "toggle",
		defaultValue: true,
		description: "Import the selected category and all descendants."
	},
	{
		key: "permission",
		label: "Permission",
		type: "select",
		defaultValue: DEFAULT_PERMISSION,
		description: "Import one audience per Knowledge Store. Use a separate, access-controlled store for each restricted audience.",
		params: {
			options: [
				{ label: "Public", value: "ALL" },
				{ label: "Registered users", value: "REGISTEREDUSERS" },
				{ label: "Agents", value: "AGENTS" }
			]
		}
	},
	{
		key: "maxArticles",
		label: "Maximum Articles",
		type: "number",
		defaultValue: DEFAULT_MAX_ARTICLES,
		params: {
			min: MIN_MAX_ARTICLES,
			max: MAX_MAX_ARTICLES
		}
	},
	{
		key: "maxChunkCharacters",
		label: "Maximum Chunk Characters",
		type: "number",
		defaultValue: DEFAULT_MAX_CHUNK_CHARACTERS,
		params: {
			min: MIN_CHUNK_CHARACTERS,
			max: MAX_CHUNK_CHARACTERS
		}
	},
	{
		key: "tags",
		label: "Tags",
		type: "chipInput",
		defaultValue: DEFAULT_TAGS,
		description: "Up to 50 distinct tags including zoho-desk and articles. Spaces become hyphens. Use letters a-z, digits, hyphens and underscores."
	}
] as const;

const uniqueTags = (value: unknown): string[] => {
	const tags = new Set(DEFAULT_TAGS);
	const supplied = value ?? [];
	if (!Array.isArray(supplied)) {
		throw new Error("Source tags must be a list.");
	}
	for (const tag of supplied) {
		if (typeof tag !== "string") {
			throw new Error("Each source tag must be text.");
		}
		const normalized = tag.trim().toLowerCase().replace(/\s+/g, "-");
		if (!normalized) continue;
		if (!/^[a-z0-9_-]+$/.test(normalized)) {
			throw new Error("Invalid source tag. Use letters a-z, digits, hyphens and underscores.");
		}
		tags.add(normalized);
		if (tags.size > MAX_SOURCE_TAGS) {
			throw new Error("At most 50 unique source tags are allowed, including zoho-desk and articles.");
		}
	}
	return [...tags];
};

const normalizeName = (value: string): string => value.trim().replace(/\s+/g, " ").toLowerCase();

const getCategoryNames = (category: IZohoKnowledgeCategory): string[] => {
	const names: string[] = [];

	if (category.name) {
		names.push(category.name);
	}

	for (const translation of category.translations || []) {
		if (translation.name) {
			names.push(translation.name);
		}
	}

	return names;
};

const getPrimaryCategoryName = (category: IZohoKnowledgeCategory): string => {
	return category.name || getCategoryNames(category)[0] || category.id || "Unnamed category";
};

const categoryMatchesName = (category: IZohoKnowledgeCategory, name: string): boolean => {
	const normalizedName = normalizeName(name);
	return getCategoryNames(category).some((candidateName: string) => normalizeName(candidateName) === normalizedName);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

const isId = (value: unknown): value is string =>
	typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value) && !/^(?:null|undefined)$/i.test(value);

const incompleteRecord = (value: unknown): boolean => {
	if (!isRecord(value)) {
		return true;
	}
	const errors = Array.isArray(value.errors) ? value.errors.length : value.errors;
	return Boolean(value.error || value.errorCode || value.errorMessage || errors || value.hasMore ||
		value.hasMoreRecords || value.nextPage || value.truncated || value.incomplete ||
		value.success === false || value.complete === false || value.isComplete === false ||
		(typeof value.status === "string" && /^(error|failed|failure)$/i.test(value.status)));
};

// "all" represents an absent selection in existing source identifiers.
const isCategoryId = (value: unknown): value is string => isId(value) && value !== "all";

const getCategoryId = (category: IZohoKnowledgeCategory, label: string): ZohoId => {
	if (incompleteRecord(category)) {
		throw new Error(`${label} is incomplete or contains an error.`);
	}
	if (!isCategoryId(category.id)) {
		throw new Error(`${label} did not include a valid id.`);
	}

	return category.id;
};

const stableTextValue = (value: unknown): string | undefined => {
	const text = optionalText(value);

	if (!text || text.toLowerCase() === "null") {
		return undefined;
	}

	return text;
};

const flattenCategories = (category: IZohoKnowledgeCategory): IZohoKnowledgeCategory[] => {
	const categories = [
		category
	];

	for (const child of category.children || []) {
		categories.push(...flattenCategories(child));
	}

	return categories;
};

const validateCategoryTree = (
	category: IZohoKnowledgeCategory,
	rootId: string,
	parentId?: string,
	seen = new Set<string>()
): void => {
	const id = getCategoryId(category, "Zoho Desk knowledge category");
	if (seen.has(id) || (category.children !== undefined && !Array.isArray(category.children))) {
		throw new Error("Invalid or repeated Zoho Desk knowledge category.");
	}
	if ((category.rootCategoryId != null && category.rootCategoryId !== rootId) ||
		(category.parentCategoryId != null && category.parentCategoryId !== parentId)) {
		throw new Error("Zoho Desk category parent or root conflicts with the category tree.");
	}
	seen.add(id);
	for (const child of category.children || []) {
		validateCategoryTree(child, rootId, id, seen);
	}
};

const findChildByName = (parent: IZohoKnowledgeCategory, segment: string): IZohoKnowledgeCategory => {
	const matches = (parent.children || []).filter((child: IZohoKnowledgeCategory) => categoryMatchesName(child, segment));

	if (matches.length === 0) {
		throw new Error("Zoho Desk category path segment was not found.");
	}

	if (matches.length > 1) {
		throw new Error("Zoho Desk category path segment is ambiguous. Use Category ID.");
	}

	return matches[0];
};

const splitCategoryPath = (categoryPath: string | undefined): string[] => {
	return (categoryPath || "")
		.split("/")
		.map((segment: string) => segment.trim())
		.filter(Boolean);
};

const resolveCategoryPath = (root: IZohoKnowledgeCategory, categoryPath: string): IZohoKnowledgeCategory => {
	let current = root;

	const segments = splitCategoryPath(categoryPath);
	if (!segments.length) {
		throw new Error("Category Path must contain a category name.");
	}
	for (const segment of segments) {
		current = findChildByName(current, segment);
	}

	return current;
};

export const validatePermission = (value: unknown): string => {
	const permission = (optionalText(value) || DEFAULT_PERMISSION).toUpperCase();
	if ((value != null && typeof value !== "string") || !["ALL", "REGISTEREDUSERS", "AGENTS"].includes(permission)) {
		throw new Error("Permission must be ALL, REGISTEREDUSERS, or AGENTS.");
	}
	return permission;
};

const buildScopeKey = (
	rootCategoryId: string | undefined,
	selectedCategoryId: string | undefined,
	includeChildCategories: boolean,
	permission: string
): string => {
	return [
		`root-${rootCategoryId || "all"}`,
		`category-${selectedCategoryId || "all"}`,
		`children-${includeChildCategories ? "true" : "false"}`,
		`permission-${permission}`
	].join(":");
};

const buildScopeLabel = (root: IZohoKnowledgeCategory | undefined, selected: IZohoKnowledgeCategory | undefined, includeChildCategories: boolean): string => {
	if (!root && !selected) {
		return "All articles";
	}

	const rootName = root ? getPrimaryCategoryName(root) : "Category";

	if (!selected || (root && selected.id === root.id)) {
		return includeChildCategories ? `${rootName} subtree` : rootName;
	}

	const selectedName = getPrimaryCategoryName(selected);
	return includeChildCategories ? `${rootName}: ${selectedName} subtree` : `${rootName}: ${selectedName}`;
};

/** Only explicit, bounded data pages can establish that a crawl has finished. */
const readPage = <T>(response: unknown, limit: number, kind: string): T[] => {
	if (!isRecord(response) || !Array.isArray(response.data) || response.data.length > limit ||
		Object.keys(response).some(key => key !== "data")) {
		throw new Error(`Invalid Zoho Desk ${kind} list response.`);
	}
	return response.data;
};

const listRootCategories = async (connection: IZohoDeskConnection): Promise<IZohoKnowledgeCategory[]> => {
	const categories: IZohoKnowledgeCategory[] = [];
	const seen = new Set<string>();

	for (let page = 0; page < MAX_ROOT_CATEGORY_PAGES; page += 1) {
		const response = await zohoDeskRequest<unknown>(connection, {
			method: "GET",
			expectedStatus: 200,
			path: "/kbRootCategories",
			params: {
				from: page * ROOT_CATEGORY_PAGE_SIZE,
				limit: ROOT_CATEGORY_PAGE_SIZE,
				include: "publicArticlesCount,allArticlesCount,publishedArticleCount,sectionsCount"
			}
		});
		const pageCategories = readPage<IZohoKnowledgeCategory>(response, ROOT_CATEGORY_PAGE_SIZE, "root category");
		for (const category of pageCategories) {
			const id = getCategoryId(category, "Zoho Desk root category");
			if (seen.has(id)) {
				throw new Error("Repeated Zoho Desk root category.");
			}
			seen.add(id);
		}

		categories.push(...pageCategories);

		if (pageCategories.length < ROOT_CATEGORY_PAGE_SIZE) {
			return categories;
		}
	}

	throw new Error("Zoho Desk root category list is incomplete. Specify Root Category ID.");
};

const resolveRootCategoryByName = async (connection: IZohoDeskConnection, rootCategoryName: string): Promise<IZohoKnowledgeCategory> => {
	const rootCategories = await listRootCategories(connection);
	const matches = rootCategories.filter((category: IZohoKnowledgeCategory) => categoryMatchesName(category, rootCategoryName));

	if (matches.length === 0) {
		throw new Error("Zoho Desk root category was not found.");
	}

	if (matches.length > 1) {
		throw new Error("Zoho Desk root category is ambiguous. Use Root Category ID.");
	}

	return matches[0];
};

const getCategoryTree = async (
	connection: IZohoDeskConnection,
	rootCategoryId: string
): Promise<IZohoKnowledgeCategory> => {
	return zohoDeskRequest<IZohoKnowledgeCategory>(connection, {
		method: "GET",
		expectedStatus: 200,
		path: `/kbRootCategories/${encodeURIComponent(rootCategoryId)}/categoryTree`,
		params: {
			sortBy: "order",
			includeTrash: false,
			include: "publicArticlesCount,allArticlesCount,publishedArticleCount,publishedArticleTemplateCount"
		}
	});
};

export const resolveArticleScope = async (
	connection: IZohoDeskConnection,
	config: {
		rootCategoryName?: unknown;
		categoryPath?: unknown;
		rootCategoryId?: unknown;
		categoryId?: unknown;
		includeChildCategories?: unknown;
		permission?: unknown;
	}
): Promise<IResolvedScope> => {
	const rootCategoryIdValue = optionalText(config.rootCategoryId);
	const rootCategoryName = optionalText(config.rootCategoryName);
	const categoryPath = optionalText(config.categoryPath);
	const categoryId = optionalText(config.categoryId);
	const includeChildCategories = optionalBoolean(config.includeChildCategories, true);
	const permission = validatePermission(config.permission);

	if ((rootCategoryIdValue && !isCategoryId(rootCategoryIdValue)) || (categoryId && !isCategoryId(categoryId))) {
		throw new Error("Invalid Zoho Desk category identifier.");
	}

	if (!rootCategoryIdValue && !rootCategoryName && !categoryId && categoryPath) {
		throw new Error("Root Category Name or Root Category ID is required when Category Path is set.");
	}

	if (!rootCategoryIdValue && !rootCategoryName && categoryId && includeChildCategories) {
		throw new Error("Root Category Name or Root Category ID is required when Category ID is used with Include Child Categories.");
	}

	if (!rootCategoryIdValue && !rootCategoryName) {
		return {
			scopeKey: buildScopeKey(undefined, categoryId, false, permission),
			scopeLabel: categoryId ? `Category ${categoryId}` : "All articles",
			selectedCategoryId: categoryId,
			categoryIds: categoryId ? [
				categoryId
			] : [],
			exhaustive: true
		};
	}

	const rootCategory = rootCategoryIdValue
		? {
			id: rootCategoryIdValue,
			name: rootCategoryName || rootCategoryIdValue
		}
		: await resolveRootCategoryByName(connection, requiredText(rootCategoryName, "Root Category Name"));
	const rootCategoryId = getCategoryId(rootCategory, "Zoho Desk root category");
	validateCategoryTree(rootCategory, rootCategoryId);
	const tree = await getCategoryTree(connection, rootCategoryId);
	validateCategoryTree(tree, rootCategoryId);
	if (tree.id !== rootCategoryId || (!rootCategoryIdValue && !categoryMatchesName(tree, rootCategoryName))) {
		throw new Error("Zoho Desk category tree does not match the selected root.");
	}
	const selectedCategory = categoryId
		? flattenCategories(tree).find(category => category.id === categoryId)
		: categoryPath
			? resolveCategoryPath(tree, categoryPath)
			: tree;

	if (!selectedCategory) {
		throw new Error(`Zoho Desk category ID "${categoryId}" was not found under root category ${rootCategoryId}.`);
	}

	const selectedCategoryId = getCategoryId(selectedCategory, "Zoho Desk selected category");
	const categories = includeChildCategories
		? flattenCategories(selectedCategory)
		: [
			selectedCategory
		];
	const categoryIds = categories.map((category: IZohoKnowledgeCategory) => getCategoryId(category, "Zoho Desk category"));
	const categoryParents = new Map<string, string>();
	if (includeChildCategories) {
		for (const parent of categories) {
			for (const child of parent.children || []) {
				categoryParents.set(child.id, parent.id);
			}
		}
	}

	return {
		scopeKey: buildScopeKey(rootCategoryId, selectedCategoryId, includeChildCategories, permission),
		scopeLabel: buildScopeLabel(tree, selectedCategory, includeChildCategories),
		rootCategoryId,
		rootCategoryName: getPrimaryCategoryName(tree),
		selectedCategoryId,
		selectedCategoryName: getPrimaryCategoryName(selectedCategory),
		categoryIds,
		categoryParents,
		// Include ancestors outside the selected subtree so moving the selection is detectable.
		treeHash: digest(flattenCategories(tree).map(category => [
			category.id, category.parentCategoryId, category.rootCategoryId, getCategoryNames(category),
			category.children?.map(child => child.id)
		])),
		exhaustive: !includeChildCategories || categories.every(category => Array.isArray(category.children))
	};
};

const matchesLabel = (value: unknown, label: string): boolean =>
	typeof value === "string" && value.trim().toUpperCase() === label.toUpperCase();

/** A category request can include descendants, but never a sibling or ancestor. */
const belongsToCategory = (actual: string, requested: string, parents?: Map<string, string>): boolean => {
	for (let id = actual; id; id = parents?.get(id)) {
		if (id === requested) {
			return true;
		}
	}
	return false;
};

const checkListedArticle = (item: IZohoArticleListItem, permission: string): void => {
	if (incompleteRecord(item) || !isId(item.id) ||
		(item.status !== undefined && !matchesLabel(item.status, "Published")) ||
		(item.permission !== undefined && !matchesLabel(item.permission, permission)) ||
		(item.categoryId !== undefined && !isId(item.categoryId)) ||
		(item.category?.id !== undefined && (!isId(item.category.id) || (item.categoryId && item.categoryId !== item.category.id)))) {
		throw new Error("Zoho Desk article list contains an invalid entry or a conflicting publication, category or permission.");
	}
};

export const listArticlesForCategories = async (
	connection: IZohoDeskConnection,
	categoryIds: string[],
	maxArticles: number,
	permissionValue: string | undefined,
	categoryParents?: Map<string, string>
): Promise<IListArticlesResult> => {
	const permission = validatePermission(permissionValue);
	const categoryQueue = categoryIds.length ? categoryIds : [
		undefined
	];
	const articles: IArticleCandidate[] = [];
	const seenArticles = new Map<string, IArticleCandidate>();
	const listing = createHash("sha256");
	let truncated = false;

	for (let categoryIndex = 0; categoryIndex < categoryQueue.length; categoryIndex += 1) {
		const categoryId = categoryQueue[categoryIndex];
		const seenInCategory = new Set<string>();
		let from = 0;
		let exhaustedCategory = false;

		while (articles.length < maxArticles) {
			const params: Record<string, unknown> = {
				from,
				limit: ARTICLE_PAGE_SIZE,
				status: "Published",
				permission
			};

			if (categoryId) {
				params.categoryId = categoryId;
			}

			const response = await zohoDeskRequest<unknown>(connection, {
				method: "GET",
				expectedStatus: 200,
				path: "/articles",
				params
			});
			const pageArticles = readPage<IZohoArticleListItem>(response, ARTICLE_PAGE_SIZE, "article");
			// Compare page boundaries and order before deduplication can hide a shifted row.
			listing.update(JSON.stringify([categoryId, from, pageArticles.length]));

			for (const entry of pageArticles) {
				checkListedArticle(entry, permission);
				const item = { ...entry, categoryId: entry.categoryId ?? entry.category?.id };
				listing.update(JSON.stringify([
					item.id, item.categoryId, item.rootCategoryId, item.category?.name, item.category?.locale,
					item.status, item.permission, item.latestPublishedVersion, item.latestVersion,
					item.translationId, item.locale, item.modifiedTime, item.title, item.summary
				]));
				if (categoryId && item.categoryId && !belongsToCategory(item.categoryId, categoryId, categoryParents)) {
					throw new Error("Zoho Desk article list contains an item outside the requested category.");
				}
				if (seenInCategory.has(item.id)) {
					throw new Error("Repeated Zoho Desk article in the same category. Pagination is unreliable.");
				}
				seenInCategory.add(item.id);
				const existing = seenArticles.get(item.id);
				if (existing) {
					// A parent's list may also contain its child categories' articles.
					const previous = existing.item;
					existing.listedUnder.push(categoryId);
					for (const key of ["categoryId", "rootCategoryId", "translationId", "latestPublishedVersion"] as const) {
						const prior = stableTextValue(previous[key]);
						const current = stableTextValue(item[key]);
						if (prior && current && prior !== current) {
							throw new Error("Conflicting Zoho Desk article listings across categories.");
						}
						if (!prior && current) {
							previous[key] = current;
						}
					}
					continue;
				}

				if (articles.length >= maxArticles) {
					truncated = true;
					break;
				}

				const candidate = { item, listedUnder: categoryId ? [categoryId] : [] };
				seenArticles.set(item.id, candidate);
				articles.push(candidate);
			}

			if (truncated || pageArticles.length < ARTICLE_PAGE_SIZE) {
				exhaustedCategory = pageArticles.length < ARTICLE_PAGE_SIZE;
				break;
			}

			from += ARTICLE_PAGE_SIZE;
		}

		if (truncated) {
			break;
		}

		if (!exhaustedCategory && articles.length >= maxArticles) {
			truncated = true;
			break;
		}

		if (exhaustedCategory && articles.length >= maxArticles && categoryIndex < categoryQueue.length - 1) {
			truncated = true;
			break;
		}
	}

	return {
		articles,
		listingHash: listing.digest("hex"),
		truncated
	};
};

const getArticleDetail = async (
	connection: IZohoDeskConnection,
	candidate: IArticleCandidate
): Promise<IZohoArticleDetail> => {
	const params: Record<string, unknown> = {};
	const latestPublishedVersion = stableTextValue(candidate.item.latestPublishedVersion);

	if (latestPublishedVersion) {
		params.version = latestPublishedVersion;
	}

	return zohoDeskRequest<IZohoArticleDetail>(connection, {
		method: "GET",
		expectedStatus: 200,
		path: `/articles/${encodeURIComponent(String(candidate.item.id))}`,
		params
	});
};

/** Detail is authoritative. Never inherit publication or permission from an earlier list response. */
const checkedArticle = (
	candidate: IArticleCandidate,
	detail: IZohoArticleDetail,
	scope: IResolvedScope,
	permission: string
): IZohoArticleDetail => {
	const listed = candidate.item;
	if (incompleteRecord(detail) || detail.id !== listed.id ||
		!matchesLabel(detail.status, "Published") || !matchesLabel(detail.permission, permission)) {
		throw new Error(`Zoho Desk article ${listed.id} lacks matching identity, published status or permission.`);
	}
	const categoryId = detail.categoryId ?? detail.category?.id;
	if (candidate.listedUnder.some(id => !belongsToCategory(categoryId, id, scope.categoryParents)) ||
		(listed.categoryId && listed.categoryId !== categoryId) ||
		(detail.category?.id && detail.category.id !== categoryId) ||
		(scope.rootCategoryId && [listed.rootCategoryId, detail.rootCategoryId].some(id => id && id !== scope.rootCategoryId))) {
		throw new Error(`Zoho Desk article ${listed.id} does not match the selected category.`);
	}
	for (const key of ["rootCategoryId", "latestPublishedVersion", "translationId"] as const) {
		const expected = stableTextValue(listed[key]);
		const actual = stableTextValue(detail[key]);
		if (expected && actual && expected !== actual) {
			throw new Error(`Zoho Desk article ${listed.id} changed during import. Retry the sync.`);
		}
	}
	if (typeof detail.answer !== "string" || !stripHtml(detail.answer).trim() ||
		typeof detail.title !== "string" || !detail.title.trim()) {
		throw new Error(`Zoho Desk article ${listed.id} lacks a usable title or answer.`);
	}
	return {
		...detail,
		categoryId,
		permission,
		status: "Published",
		latestPublishedVersion: stableTextValue(detail.latestPublishedVersion) || stableTextValue(listed.latestPublishedVersion),
		latestVersion: stableTextValue(detail.latestVersion) || stableTextValue(listed.latestVersion),
		rootCategoryId: detail.rootCategoryId || listed.rootCategoryId,
		translationId: detail.translationId || listed.translationId
	};
};

const buildArticleText = (article: IZohoArticleDetail): string => {
	const parts = [
		decodeHtmlEntities(article.title),
		article.summary ? stripHtml(article.summary) : undefined,
		article.category?.name ? `Category: ${decodeHtmlEntities(article.category.name)}` : undefined,
		article.answer ? stripHtml(article.answer) : undefined
	]
		.map((part: string | undefined) => part ? normalizePlainText(part) : "")
		.filter(Boolean);

	return parts.join("\n\n");
};

const buildSourceDescription = (article: IZohoArticleDetail): string => {
	const label = sanitizeDescriptionLabel(article.title || article.articleNumber || article.id || "article");

	// sanitizeDescriptionLabel yields plain ASCII.
	return `Zoho Desk article ${label}`.slice(0, MAX_SOURCE_DESCRIPTION).trimEnd();
};

const buildSourceName = (
	sourcePrefix: string, scopeLabel: string, article: IZohoArticleDetail, externalIdentifier: string
): string => {
	const title = normalizePlainText(decodeHtmlEntities(article.title || article.articleNumber || article.id || "Untitled article"));
	const label = `${sourcePrefix}: ${scopeLabel}: ${title}`;
	const suffix = ` [${digest(externalIdentifier).slice(0, 12)}]`;
	const available = MAX_SOURCE_NAME - suffix.length;
	if (label.length <= available) return label + suffix;
	// Shorten the display name only. Keep the identity and the disambiguating hash intact.
	const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label);
	const cut = segments.containing(available).index;
	return (label.slice(0, cut).trimEnd() || DEFAULT_SOURCE_PREFIX) + suffix;
};

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type ArticleTenant = { dataCenter: string; orgId: string };

const tenantKey = ({ dataCenter, orgId }: ArticleTenant): string => digest([dataCenter, orgId]).slice(0, 24);

export const buildArticleSourcePrefix = (
	tenant: ArticleTenant,
	sourcePrefix: string,
	scopeKey: string,
	permission: string
): string => {
	const scopeId = digest([sourcePrefix, scopeKey]).slice(0, 24);
	return `zohoDesk:v2:${tenantKey(tenant)}:${permission}:${scopeId}:article:`;
};

/** Cognigy supplies this connector's prior sources. Store-level audience separation remains an admin responsibility. */
const checkSourceAudience = (tenant: ArticleTenant, permission: string, sources: IKnowledge.KnowledgeSource[]): void => {
	const owner = tenantKey(tenant);
	for (const source of sources) {
		const match = SOURCE_PATTERN.exec(source.externalIdentifier || "");
		if (match && (match[1] !== owner || match[2] !== permission)) {
			throw new Error("Existing Zoho Desk sources use another organization, region or audience. Use a separate Knowledge Store.");
		}
	}
};

const metadataValue = (value: unknown): string | undefined => {
	if (value === undefined || value === null || value === "") {
		return undefined;
	}

	return String(value);
};

const buildMetadata = (
	article: IZohoArticleDetail,
	scope: IResolvedScope
): Record<string, string | number | boolean> => {
	const metadata: Record<string, string | number | boolean> = {
		articleId: String(article.id || ""),
		source: "zoho-desk",
		scopeKey: scope.scopeKey
	};
	const optionalMetadata: Record<string, unknown> = {
		articleNumber: article.articleNumber,
		categoryId: article.categoryId || (article.category && article.category.id),
		categoryName: article.category && article.category.name,
		latestPublishedVersion: article.latestPublishedVersion,
		latestVersion: article.latestVersion,
		locale: article.locale,
		permission: article.permission,
		portalUrl: article.portalUrl,
		rootCategoryId: article.rootCategoryId || scope.rootCategoryId,
		rootCategoryName: scope.rootCategoryName,
		selectedCategoryId: scope.selectedCategoryId,
		selectedCategoryName: scope.selectedCategoryName,
		status: article.status,
		translationId: article.translationId,
		webUrl: article.webUrl
	};

	Object.keys(optionalMetadata).forEach((key: string) => {
		const value = metadataValue(optionalMetadata[key]);

		if (value) {
			metadata[key] = value;
		}
	});

	// Reserve the final pair for the per-chunk index before touching the source.
	if (Object.keys(metadata).length + 1 > 20 || Object.values(metadata).some(value => String(value).length > 1000)) {
		throw new Error("Zoho Desk article metadata exceeds 20 fields or 1000 characters per value.");
	}
	return metadata;
};

export const deleteStaleSources = async (
	api: IKnowledge.KnowledgeApi,
	sources: IKnowledge.KnowledgeSource[],
	seenExternalIdentifiers: Set<string>,
	identifierPrefix: string,
	confirm?: () => Promise<void>
): Promise<void> => {
	const stale = sources.filter(source => {
		const externalIdentifier = source.externalIdentifier || "";
		return SOURCE_PATTERN.test(externalIdentifier) && externalIdentifier.startsWith(identifierPrefix) &&
			!seenExternalIdentifiers.has(externalIdentifier);
	});
	if (!stale.length) {
		return;
	}
	const ids = new Set(stale.map(source => source.knowledgeSourceId));
	if (ids.size !== stale.length || new Set(stale.map(source => source.externalIdentifier)).size !== stale.length ||
		stale.some(source => typeof source.knowledgeSourceId !== "string" || !source.knowledgeSourceId.trim()) ||
		sources.filter(source => ids.has(source.knowledgeSourceId)).length !== stale.length) {
		throw new Error("Ambiguous Cognigy knowledge source IDs. Skipping Zoho Desk cleanup.");
	}
	await confirm?.();
	for (const knowledgeSourceId of ids) {
		try {
			await api.deleteKnowledgeSource({ knowledgeSourceId });
		} catch {
			throw new Error("Could not remove a stale Zoho Desk knowledge source.");
		}
	}
};

export const zohoDeskKnowledgeConnector = createKnowledgeConnector({
	type: "zohoDeskKnowledgeConnector",
	label: "Zoho Desk Articles",
	summary: "Import published Zoho Desk help-center articles into Cognigy Knowledge.",
	fields,
	function: async ({ config, sources, api }) => {
		const configuredConnection = config.connection as IZohoDeskConnection;
		const sourcePrefix = requiredText(config.knowledgeSourcePrefix || DEFAULT_SOURCE_PREFIX, "Knowledge Source Prefix");
		const maxArticles = integerInRange(config.maxArticles, "Maximum Articles", DEFAULT_MAX_ARTICLES, MIN_MAX_ARTICLES, MAX_MAX_ARTICLES);
		const maxChunkCharacters = Math.min(MAX_CHUNK_CHARACTERS, integerInRange(
			config.maxChunkCharacters,
			"Maximum Chunk Characters",
			DEFAULT_MAX_CHUNK_CHARACTERS,
			MIN_CHUNK_CHARACTERS,
			LEGACY_MAX_CHUNK_CHARACTERS
		));
		const permission = validatePermission(config.permission);
		const tags = uniqueTags(config.tags);
		const tenant = await resolveZohoOrganization(configuredConnection);
		checkSourceAudience(tenant, permission, sources);
		const connection = { ...configuredConnection, ...tenant };
		const scopeConfig = {
			rootCategoryName: config.rootCategoryName,
			categoryPath: config.categoryPath,
			rootCategoryId: config.rootCategoryId,
			categoryId: config.categoryId,
			includeChildCategories: config.includeChildCategories,
			permission
		};
		const scope = await resolveArticleScope(connection, scopeConfig);
		const identifierPrefix = buildArticleSourcePrefix(tenant, sourcePrefix, scope.scopeKey, permission);
		const list = (selection: IResolvedScope) =>
			listArticlesForCategories(connection, selection.categoryIds, maxArticles, permission, selection.categoryParents);
		const result = await list(scope);
		const seenExternalIdentifiers = new Set<string>();
		const knownSourceIds = new Set(sources.map(source => source.knowledgeSourceId));

		for (const candidate of result.articles) {
			const detail = await getArticleDetail(connection, candidate);
			const article = checkedArticle(candidate, detail, scope, permission);
			const text = buildArticleText(article);
			const chunks = chunkText(text, maxChunkCharacters);

			const externalIdentifier = identifierPrefix + article.id;
			seenExternalIdentifiers.add(externalIdentifier);

			const name = buildSourceName(sourcePrefix, scope.scopeLabel, article, externalIdentifier);
			const description = buildSourceDescription(article);
			const metadata = buildMetadata(article, scope);
			const contentHashOrTimestamp = digest({ version: 2, name, description, tags, metadata, chunks });
			let source: { knowledgeSourceId: string } | null;

			try {
				source = await api.upsertKnowledgeSource({
					name,
					description,
					tags,
					chunkCount: chunks.length,
					contentHashOrTimestamp,
					externalIdentifier
				});
			} catch {
				throw new Error(`Failed to upsert Zoho Desk article ${article.id}.`);
			}

			if (source === null) {
				continue;
			}
			if (typeof source?.knowledgeSourceId !== "string" || !source.knowledgeSourceId.trim()) {
				throw new Error(`Missing Cognigy source ID after upserting Zoho Desk article ${article.id}.`);
			}
			// Updates target a temporary source. Never write to or roll back an existing source.
			const { knowledgeSourceId } = source;
			if (knownSourceIds.has(knowledgeSourceId)) {
				throw new Error("Cognigy returned an existing knowledge source ID for ingestion.");
			}
			knownSourceIds.add(knowledgeSourceId);

			for (let index = 0; index < chunks.length; index += 1) {
				try {
					await api.createKnowledgeChunk({
						knowledgeSourceId,
						text: chunks[index],
						data: { ...metadata, chunkIndex: index }
					});
				} catch {
					const message = `Failed to create Zoho Desk article ${article.id} chunk ${index + 1}/${chunks.length}.`;
					// A partial source can retain the final hash and block an unchanged retry.
					try {
						await api.deleteKnowledgeSource({ knowledgeSourceId });
					} catch {
						throw new Error(`${message} Could not remove the incomplete source. Inspect it before retrying.`);
					}
					throw new Error(message);
				}
			}
		}

		if (!result.truncated && scope.exhaustive) {
			await deleteStaleSources(api, sources, seenExternalIdentifiers, identifierPrefix, async () => {
				const confirmed = await resolveArticleScope(connection, scopeConfig);
				if (!confirmed.exhaustive || confirmed.scopeKey !== scope.scopeKey || confirmed.treeHash !== scope.treeHash) {
					throw new Error("Zoho Desk categories changed or are incomplete. Cleanup skipped. Retry the sync.");
				}
				const verification = await list(confirmed);
				if (verification.truncated || verification.listingHash !== result.listingHash) {
					throw new Error("Zoho Desk article listings changed or are incomplete. Cleanup skipped. Retry the sync.");
				}
			});
		}
	}
});
