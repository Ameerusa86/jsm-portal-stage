import { NextRequest, NextResponse } from "next/server";
import { getJiraAuthContext, JiraAuthContext } from "@/lib/jira";
import { getConfluenceFolderLockContext } from "@/lib/confluence-folders";

export const dynamic = "force-dynamic";

/**
 * Extracts substantive search terms, handles conversational phrases,
 * and preserves compound/de-hyphenated variants for prefix search.
 * e.g., "I can't connect to em-secur" -> cleanKeywords: ["connect", "em", "secur"], compoundTerms: ["emsecur"]
 */
function extractSearchTerms(rawQuery: string): {
  cleanKeywords: string[];
  compoundTerms: string[];
  sanitizedText: string;
} {
  const stopWords = new Set([
    "i",
    "me",
    "my",
    "myself",
    "we",
    "our",
    "ours",
    "ourselves",
    "you",
    "your",
    "yours",
    "he",
    "him",
    "his",
    "she",
    "her",
    "hers",
    "it",
    "its",
    "they",
    "them",
    "their",
    "what",
    "which",
    "who",
    "whom",
    "this",
    "that",
    "these",
    "those",
    "am",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "have",
    "has",
    "had",
    "having",
    "do",
    "does",
    "did",
    "doing",
    "a",
    "an",
    "the",
    "and",
    "but",
    "if",
    "or",
    "because",
    "as",
    "until",
    "while",
    "of",
    "at",
    "by",
    "for",
    "with",
    "about",
    "against",
    "between",
    "into",
    "through",
    "during",
    "before",
    "after",
    "above",
    "below",
    "to",
    "from",
    "up",
    "down",
    "in",
    "out",
    "on",
    "off",
    "over",
    "under",
    "again",
    "further",
    "then",
    "once",
    "here",
    "there",
    "when",
    "where",
    "why",
    "how",
    "all",
    "any",
    "both",
    "each",
    "few",
    "more",
    "most",
    "other",
    "some",
    "such",
    "no",
    "nor",
    "not",
    "only",
    "own",
    "same",
    "so",
    "than",
    "too",
    "very",
    "can",
    "cant",
    "cannot",
    "will",
    "wont",
    "just",
    "don",
    "dont",
    "should",
    "shouldnt",
    "now",
    "keeps",
    "keep",
    "kept",
    "getting",
    "got",
    "please",
    "help",
    "tried",
    "trying",
    "im",
    "ive",
    "id",
    "trouble",
    "need",
    "want",
    "like",
    "tell",
    "show",
    "give",
    "thanks",
    "thank",
  ]);

  const lower = rawQuery.toLowerCase().replace(/['’]/g, "");

  // Capture collapsed variants of hyphenated/punctuated words (e.g. "em-secur" -> "emsecur", "wi-fi" -> "wifi")
  const compoundCandidates: string[] = [];
  for (const rawToken of lower.split(/\s+/)) {
    if (/^[a-z0-9]+(?:[-|/_][a-z0-9]+)+$/.test(rawToken)) {
      const collapsed = rawToken.replace(/[^a-z0-9]/g, "");
      if (collapsed.length >= 3 && !stopWords.has(collapsed)) {
        compoundCandidates.push(collapsed);
      }
    }
  }

  // Strip contractions, punctuation, and special characters into clean text
  const sanitized = lower
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = sanitized.split(/\s+/).filter(Boolean);
  const keywords = tokens.filter(
    (token) => !stopWords.has(token) && token.length > 1,
  );

  const uniqueKeywords = Array.from(new Set(keywords));
  const fallback = Array.from(new Set(tokens.filter((t) => t.length > 1)));
  const finalKeywords = uniqueKeywords.length > 0 ? uniqueKeywords : fallback;

  return {
    cleanKeywords: finalKeywords,
    compoundTerms: Array.from(new Set(compoundCandidates)),
    sanitizedText: sanitized,
  };
}

/**
 * Spaces or labels reserved for internal governance/compliance that should not be exposed.
 */
const RESTRICTED_SPACES = [
  "compliance",
  "comp",
  "legal",
  "audit",
  "grc",
  "soc2",
  "iso",
  "confidential",
  "governance",
];

const RESTRICTED_SPACES_SET = new Set(RESTRICTED_SPACES);

function isComplianceOrRestricted(article: {
  title?: string;
  source?: { spaceKey?: string };
  spaceKey?: string;
  spaceName?: string;
}): boolean {
  const spaceKey = (
    article.source?.spaceKey ||
    article.spaceKey ||
    ""
  ).toLowerCase();
  const spaceName = (article.spaceName || "").toLowerCase();
  const title = (article.title || "").toLowerCase();

  if (RESTRICTED_SPACES_SET.has(spaceKey)) return true;
  if (
    spaceName.includes("compliance") ||
    spaceName.includes("legal & governance") ||
    spaceName.includes("internal audit")
  ) {
    return true;
  }
  if (
    title.startsWith("[compliance]") ||
    title.startsWith("[internal]") ||
    title.startsWith("[confidential]")
  ) {
    return true;
  }
  return false;
}

interface JsmRawArticle {
  id?: string | number;
  title: string;
  excerpt?: string;
  source?: {
    type?: string;
    pageId?: string | number;
    spaceKey?: string;
  };
  content?: {
    iframeSrc?: string;
  };
  spaceKey?: string;
  spaceName?: string;
  [key: string]: unknown;
}

interface ConfluenceCqlResult {
  content?: {
    id?: string | number;
    type?: string;
    title?: string;
    space?: {
      key?: string;
      name?: string;
    };
  };
  title?: string;
  excerpt?: string;
  resultGlobalContainer?: {
    title?: string;
  };
}

interface NormalizedKbArticle {
  id: string;
  title: string;
  excerpt: string;
  source: {
    pageId: string;
    spaceKey?: string;
    type: string;
  };
  spaceKey?: string;
  portalUrl: string;
  content?: {
    iframeSrc?: string;
  };
}

function escapeCqlTerm(term: string): string {
  return term
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[*?]+/g, "")
    .trim();
}

function cleanSnippetText(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/@@@hl@@@/g, "")
    .replace(/@@@endhl@@@/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolves Confluence REST API base URL & authorization header.
 * Supports both Service Account Basic Auth (direct site `/wiki/rest/api/search`)
 * and Atlassian OAuth 2.0 3LO (`https://api.atlassian.com/ex/confluence/{cloudId}/wiki/rest/api/search`).
 */
function resolveConfluenceApiContext(authCtx: JiraAuthContext): {
  wikiBaseUrl: string;
  wikiAuthHeader: string;
} | null {
  const { JIRA_USER_EMAIL, JIRA_API_TOKEN } = process.env;
  if (JIRA_USER_EMAIL && JIRA_API_TOKEN) {
    const wikiBaseUrl = (
      authCtx.siteUrl ||
      process.env.JIRA_BASE_URL ||
      authCtx.baseUrl
    )
      .replace(/\/+$/, "")
      .replace(/\/wiki$/, "");

    const wikiAuthHeader = `Basic ${Buffer.from(
      `${JIRA_USER_EMAIL.trim()}:${JIRA_API_TOKEN.trim()}`,
    ).toString("base64")}`;

    return { wikiBaseUrl, wikiAuthHeader };
  }

  if (authCtx.authType === "oauth" && authCtx.cloudId && authCtx.authHeader) {
    return {
      wikiBaseUrl: `https://api.atlassian.com/ex/confluence/${authCtx.cloudId}`,
      wikiAuthHeader: authCtx.authHeader,
    };
  }

  if (authCtx.authHeader && authCtx.baseUrl) {
    const wikiBaseUrl = (authCtx.siteUrl || authCtx.baseUrl)
      .replace(/\/+$/, "")
      .replace(/\/wiki$/, "");
    return { wikiBaseUrl, wikiAuthHeader: authCtx.authHeader };
  }

  return null;
}

/**
 * Builds prefix-aware CQL clauses for individual single-word tokens so partial words
 * like "ems", "emsec", or "emsecur" match "EMSecure" immediately while typing.
 */
function buildCqlTermClauses(
  terms: string[],
  mode: "full-wildcard" | "title-wildcard" | "exact" = "full-wildcard",
): string[] {
  const cleanTokens = Array.from(
    new Set(
      terms
        .flatMap((t) => t.split(/\s+/))
        .map((t) => escapeCqlTerm(t))
        .filter((t) => t.length >= 2),
    ),
  );

  return cleanTokens.map((t) => {
    if (mode === "exact") {
      return `(title ~ "${t}" OR text ~ "${t}")`;
    }
    if (mode === "title-wildcard" || t.length === 2) {
      // For 2-char prefixes (e.g. "em", "vp"), enable prefix wildcard on titles
      // and exact token match on body text to avoid overly broad full-text scans.
      return `(title ~ "${t}" OR title ~ "${t}*" OR text ~ "${t}")`;
    }
    // For 3+ char prefixes (e.g. "ems", "emsecur"), match both exact and prefix wildcard in title & body.
    return `(title ~ "${t}" OR title ~ "${t}*" OR text ~ "${t}" OR text ~ "${t}*")`;
  });
}

/**
 * Executes a prefix-enabled Confluence CQL search within a strict scope clause
 * (either locked folder IDs or JSM-linked Confluence space keys), with automatic
 * fallback if Lucene wildcard limits are hit or if multi-term AND needs OR relaxation.
 */
async function executeScopedConfluenceCqlSearch(params: {
  wikiBaseUrl: string;
  wikiAuthHeader: string;
  scopeClause: string;
  terms: string[];
  compoundTerms?: string[];
  limit?: number;
}): Promise<ConfluenceCqlResult[]> {
  const {
    wikiBaseUrl,
    wikiAuthHeader,
    scopeClause,
    terms,
    compoundTerms = [],
    limit = 15,
  } = params;

  const fullWildcardClauses = buildCqlTermClauses(terms, "full-wildcard");
  if (fullWildcardClauses.length === 0) {
    return [];
  }

  const runCql = async (cql: string): Promise<{ ok: boolean; results: ConfluenceCqlResult[] }> => {
    const url = `${wikiBaseUrl}/wiki/rest/api/search?cql=${encodeURIComponent(
      cql,
    )}&excerpt=highlight&limit=${limit}&expand=content.space`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: wikiAuthHeader,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      return { ok: false, results: [] };
    }
    const data = await res.json();
    return {
      ok: true,
      results: (Array.isArray(data?.results) ? data.results : []) as ConfluenceCqlResult[],
    };
  };

  // 1. Primary CQL: require all substantive keywords (with prefix wildcards) within scope
  const primaryCql = `type = page AND ${scopeClause} AND (${fullWildcardClauses.join(" AND ")})`;
  let attempt = await runCql(primaryCql);
  let activeClauses = fullWildcardClauses;

  // Defensive fallback if Confluence rejects a broad text wildcard (e.g. TooManyClauses HTTP 400)
  if (!attempt.ok) {
    const titleWildcardClauses = buildCqlTermClauses(terms, "title-wildcard");
    attempt = await runCql(
      `type = page AND ${scopeClause} AND (${titleWildcardClauses.join(" AND ")})`,
    );
    activeClauses = titleWildcardClauses;

    if (!attempt.ok) {
      const exactClauses = buildCqlTermClauses(terms, "exact");
      attempt = await runCql(
        `type = page AND ${scopeClause} AND (${exactClauses.join(" AND ")})`,
      );
      activeClauses = exactClauses;
    }
  }

  let results = attempt.results;

  // 2. Compound-word fallback: if user typed a hyphenated/punctuated term like "em-secur"
  // for a single-word title like "EMSecure", try the collapsed compound prefix before broad OR relaxation.
  const compoundClauses =
    compoundTerms.length > 0
      ? buildCqlTermClauses(compoundTerms, "full-wildcard")
      : [];

  if (results.length === 0 && compoundClauses.length > 0) {
    const compoundCql = `type = page AND ${scopeClause} AND (${compoundClauses.join(" AND ")})`;
    const compoundAttempt = await runCql(compoundCql);
    if (compoundAttempt.ok && compoundAttempt.results.length > 0) {
      results = compoundAttempt.results;
    }
  }

  // 3. Multi-keyword OR fallback: if AND returned 0 matches across multiple keywords, relax to OR inside scope.
  if (results.length === 0 && activeClauses.length > 1) {
    const combinedOrClauses = Array.from(
      new Set([...compoundClauses, ...activeClauses]),
    );
    const fallbackCql = `type = page AND ${scopeClause} AND (${combinedOrClauses.join(" OR ")})`;
    const fallbackAttempt = await runCql(fallbackCql);
    if (fallbackAttempt.ok) {
      results = fallbackAttempt.results;
    }
  }

  return results;
}

/**
 * In-memory cache of Confluence space keys linked to a specific JSM Service Desk.
 * Keyed by `${serviceDeskId}::${authScope}` to preserve strict tenant/user boundaries.
 */
const linkedSpacesCache = new Map<
  string,
  { spaceKeys: string[]; expiresAt: number }
>();
const inFlightSpacesDiscovery = new Map<string, Promise<string[]>>();

const LINKED_SPACES_TTL_MS = 15 * 60 * 1000; // 15 minutes
const EMPTY_SPACES_TTL_MS = 2 * 60 * 1000; // 2 minutes if none discovered

function getSpacesCacheKey(serviceDeskId: string, authCtx: JiraAuthContext): string {
  const authScope =
    authCtx.authType === "basic"
      ? "service"
      : authCtx.userAccountId || authCtx.userEmail || "oauth";
  return `${serviceDeskId}::${authScope}`;
}

function recordDiscoveredSpaceKeys(
  cacheKey: string,
  articles: JsmRawArticle[],
): void {
  const discovered = new Set<string>();
  const existing = linkedSpacesCache.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) {
    for (const k of existing.spaceKeys) discovered.add(k);
  }

  let added = false;
  for (const item of articles) {
    const rawKey = String(item.source?.spaceKey || item.spaceKey || "").trim();
    if (rawKey && !RESTRICTED_SPACES_SET.has(rawKey.toLowerCase())) {
      if (!discovered.has(rawKey)) {
        discovered.add(rawKey);
        added = true;
      }
    }
  }

  if (added && discovered.size > 0) {
    linkedSpacesCache.set(cacheKey, {
      spaceKeys: Array.from(discovered),
      expiresAt: Date.now() + LINKED_SPACES_TTL_MS,
    });
  }
}

async function fetchJsmKbQuery(params: {
  cleanBaseUrl: string;
  serviceDeskId: string;
  authHeader: string;
  queryText: string;
  highlight?: boolean;
  limit?: number;
}): Promise<{ ok: boolean; values: JsmRawArticle[] }> {
  const {
    cleanBaseUrl,
    serviceDeskId,
    authHeader,
    queryText,
    highlight = true,
    limit = 15,
  } = params;

  const primaryUrl = `${cleanBaseUrl}/rest/servicedeskapi/servicedesk/${encodeURIComponent(
    serviceDeskId,
  )}/knowledgebase/article?query=${encodeURIComponent(queryText)}&highlight=${highlight}&limit=${limit}`;

  let res = await fetch(primaryUrl, {
    method: "GET",
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
  });

  if (res.status === 404) {
    const fallbackUrl = `${cleanBaseUrl}/rest/servicedeskapi/knowledgebase/article?query=${encodeURIComponent(
      queryText,
    )}&serviceDeskId=${encodeURIComponent(serviceDeskId)}&highlight=${highlight}&limit=${limit}`;

    res = await fetch(fallbackUrl, {
      method: "GET",
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
    });
  }

  if (!res.ok) {
    return { ok: false, values: [] };
  }

  const data = await res.json();
  return {
    ok: true,
    values: (Array.isArray(data?.values) ? data.values : []) as JsmRawArticle[],
  };
}

/**
 * Discovers the Confluence space key(s) linked to `serviceDeskId` in JSM so
 * CQL prefix search stays strictly confined to that service desk's KB space(s).
 */
async function resolveLinkedKbSpaceKeys(params: {
  cleanBaseUrl: string;
  serviceDeskId: string;
  authCtx: JiraAuthContext;
}): Promise<string[]> {
  const { cleanBaseUrl, serviceDeskId, authCtx } = params;
  const cacheKey = getSpacesCacheKey(serviceDeskId, authCtx);
  const now = Date.now();

  const cached = linkedSpacesCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.spaceKeys;
  }

  const existingPromise = inFlightSpacesDiscovery.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const discoveryPromise = (async () => {
    try {
      const probeQueries = [
        "a",
        "e",
        "how",
        "access",
        "login",
        "setup",
        "guide",
      ];

      const settled = await Promise.allSettled(
        probeQueries.map((q) =>
          fetchJsmKbQuery({
            cleanBaseUrl,
            serviceDeskId,
            authHeader: authCtx.authHeader,
            queryText: q,
            highlight: false,
            limit: 25,
          }),
        ),
      );

      const spaceSet = new Set<string>();
      for (const item of settled) {
        if (item.status === "fulfilled" && item.value.ok) {
          for (const article of item.value.values) {
            const key = String(
              article.source?.spaceKey || article.spaceKey || "",
            ).trim();
            if (key && !RESTRICTED_SPACES_SET.has(key.toLowerCase())) {
              spaceSet.add(key);
            }
          }
        }
      }

      const spaceKeys = Array.from(spaceSet);
      linkedSpacesCache.set(cacheKey, {
        spaceKeys,
        expiresAt:
          Date.now() +
          (spaceKeys.length > 0 ? LINKED_SPACES_TTL_MS : EMPTY_SPACES_TTL_MS),
      });
      return spaceKeys;
    } catch {
      return [];
    } finally {
      inFlightSpacesDiscovery.delete(cacheKey);
    }
  })();

  inFlightSpacesDiscovery.set(cacheKey, discoveryPromise);
  return discoveryPromise;
}

/**
 * Ranks articles so exact title matches and title word-prefix matches
 * (e.g. "EMSecure..." when typing "emsecur") consistently appear first.
 */
function scoreArticleRelevance(
  article: { title: string; excerpt?: string },
  sanitizedQuery: string,
  terms: string[],
  originalIndex: number,
): number {
  const titleLower = (article.title || "").toLowerCase();
  const titleNormalized = titleLower
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const titleCompact = titleLower.replace(/[^a-z0-9]/g, "");
  const titleWords = titleNormalized.split(/\s+/).filter(Boolean);

  const excerptLower = (article.excerpt || "").toLowerCase();
  const excerptNormalized = excerptLower
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const excerptWords = excerptNormalized.split(/\s+/).filter(Boolean);

  const queryCompact = sanitizedQuery.replace(/[^a-z0-9]/g, "");

  let score = 0;

  if (sanitizedQuery && titleNormalized === sanitizedQuery) {
    score += 500;
  } else if (sanitizedQuery && titleNormalized.startsWith(sanitizedQuery)) {
    score += 350;
  } else if (sanitizedQuery && titleNormalized.includes(sanitizedQuery)) {
    score += 250;
  } else if (queryCompact.length >= 3 && titleCompact.includes(queryCompact)) {
    score += 220;
  }

  let matchedTitleTerms = 0;
  let matchedAnyTerms = 0;

  for (const term of terms) {
    if (!term) continue;
    const specificityBonus = Math.min(term.length, 10) * 2;
    let termMatched = false;

    if (titleWords.some((w) => w === term)) {
      score += 120 + specificityBonus;
      matchedTitleTerms++;
      termMatched = true;
    } else if (titleWords.some((w) => w.startsWith(term))) {
      score += 100 + specificityBonus;
      matchedTitleTerms++;
      termMatched = true;
    } else if (
      titleLower.includes(term) ||
      (term.length >= 3 && titleCompact.includes(term))
    ) {
      score += 75 + specificityBonus;
      matchedTitleTerms++;
      termMatched = true;
    }

    if (excerptWords.some((w) => w === term)) {
      score += 35 + specificityBonus;
      termMatched = true;
    } else if (excerptWords.some((w) => w.startsWith(term))) {
      score += 28 + specificityBonus;
      termMatched = true;
    } else if (excerptLower.includes(term)) {
      score += 18 + specificityBonus;
      termMatched = true;
    }

    if (termMatched) {
      matchedAnyTerms++;
    }
  }

  if (terms.length > 1) {
    if (matchedTitleTerms === terms.length) {
      score += 150;
    } else if (matchedAnyTerms === terms.length) {
      score += 80;
    }
  }

  score += Math.max(0, 15 - originalIndex);
  return score;
}

function buildPortalArticleUrl(
  pageId: string,
  serviceDeskId: string,
  requestedServiceDeskId: string | null,
): string {
  let portalUrl = `/article/${pageId}?serviceDeskId=${serviceDeskId}`;
  if (!requestedServiceDeskId) {
    portalUrl += "&fromHome=true";
  }
  return portalUrl;
}

function normalizeCqlResults(params: {
  cqlResults: ConfluenceCqlResult[];
  serviceDeskId: string;
  requestedServiceDeskId: string | null;
}): NormalizedKbArticle[] {
  const { cqlResults, serviceDeskId, requestedServiceDeskId } = params;
  const seenIds = new Set<string>();
  const normalized: NormalizedKbArticle[] = [];

  for (const item of cqlResults) {
    const pageId = String(item.content?.id || "");
    if (!pageId || seenIds.has(pageId)) continue;

    const spaceKey = item.content?.space?.key;
    const spaceName =
      item.content?.space?.name || item.resultGlobalContainer?.title;
    const rawTitle = item.title || item.content?.title;

    if (
      isComplianceOrRestricted({
        title: rawTitle,
        spaceKey,
        spaceName,
      })
    ) {
      continue;
    }

    seenIds.add(pageId);
    normalized.push({
      id: pageId,
      title: cleanSnippetText(rawTitle),
      excerpt: cleanSnippetText(item.excerpt),
      source: {
        pageId,
        spaceKey,
        type: "confluence",
      },
      spaceKey,
      portalUrl: buildPortalArticleUrl(
        pageId,
        serviceDeskId,
        requestedServiceDeskId,
      ),
    });
  }

  return normalized;
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const query = searchParams.get("query");

    if (!query || query.trim() === "") {
      return NextResponse.json({ results: [] });
    }

    const authCtx = await getJiraAuthContext();
    const {
      isConfigured,
      authHeader,
      baseUrl,
      serviceDeskId: defaultServiceDeskId,
    } = authCtx;

    const requestedServiceDeskId = searchParams.get("serviceDeskId");
    const serviceDeskId = requestedServiceDeskId || defaultServiceDeskId;

    if (!isConfigured || !serviceDeskId || !authHeader) {
      return NextResponse.json({ results: [] });
    }

    // 1. Process search terms
    const { cleanKeywords, compoundTerms, sanitizedText } =
      extractSearchTerms(query);
    const searchQuery =
      cleanKeywords.length > 0
        ? cleanKeywords.join(" ")
        : sanitizedText || query.trim();

    if (!searchQuery) {
      return NextResponse.json({ results: [] });
    }

    const terms =
      cleanKeywords.length > 0
        ? cleanKeywords
        : sanitizedText
          ? sanitizedText.split(/\s+/).filter((t) => t.length >= 2)
          : [];

    const rankingTerms = Array.from(new Set([...terms, ...compoundTerms]));
    const confluenceCtx = resolveConfluenceApiContext(authCtx);

    // 2. Check if Confluence Folder Lock is active
    const folderLock = getConfluenceFolderLockContext(serviceDeskId);

    if (folderLock.isLocked) {
      // If strict lock is active but 0 folder IDs are configured, block all articles
      if (folderLock.folderIds.length === 0 || !confluenceCtx) {
        return NextResponse.json({
          results: [],
          serviceDeskId,
          lockedFolderIds: [],
          source: "confluence-folder-lock",
        });
      }

      if (terms.length === 0) {
        return NextResponse.json({
          results: [],
          serviceDeskId,
          lockedFolderIds: folderLock.folderIds,
          source: "confluence-folder-lock",
        });
      }

      const folderList = folderLock.folderIds.join(", ");
      const folderClause = `(ancestor IN (${folderList}) OR id IN (${folderList}))`;

      const cqlResults = await executeScopedConfluenceCqlSearch({
        wikiBaseUrl: confluenceCtx.wikiBaseUrl,
        wikiAuthHeader: confluenceCtx.wikiAuthHeader,
        scopeClause: folderClause,
        terms,
        compoundTerms,
        limit: 15,
      });

      const lockedArticles = normalizeCqlResults({
        cqlResults,
        serviceDeskId,
        requestedServiceDeskId,
      })
        .map((article, idx) => ({
          article,
          score: scoreArticleRelevance(
            article,
            sanitizedText,
            rankingTerms,
            idx,
          ),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 15)
        .map((entry) => entry.article);

      return NextResponse.json({
        results: lockedArticles,
        serviceDeskId,
        lockedFolderIds: folderLock.folderIds,
        source: "confluence-folder-lock",
      });
    }

    // 3. Default (Unrestricted) Mode:
    // Combine JSM Service Desk Knowledge Base API with prefix-enabled Confluence CQL
    // strictly scoped to the Confluence space(s) linked to this JSM Service Desk.
    // This ensures partial/in-progress words like "emsecur" immediately surface "EMSecure" articles.
    const cleanBaseUrl = baseUrl.replace(/\/+$/, "");
    const spacesCacheKey = getSpacesCacheKey(serviceDeskId, authCtx);

    const jsmSearchPromise = (async (): Promise<JsmRawArticle[]> => {
      const primary = await fetchJsmKbQuery({
        cleanBaseUrl,
        serviceDeskId,
        authHeader,
        queryText: searchQuery,
        highlight: true,
        limit: 15,
      });

      if (!primary.ok) {
        return [];
      }

      let rawResults = primary.values;

      // If multi-keyword search returned no results and distinct from original query, try original query as fallback
      if (rawResults.length === 0 && query.trim() !== searchQuery) {
        const secondary = await fetchJsmKbQuery({
          cleanBaseUrl,
          serviceDeskId,
          authHeader,
          queryText: query.trim(),
          highlight: true,
          limit: 15,
        });
        if (secondary.ok && secondary.values.length > 0) {
          rawResults = secondary.values;
        }
      }

      if (rawResults.length > 0) {
        recordDiscoveredSpaceKeys(spacesCacheKey, rawResults);
      }

      return rawResults;
    })();

    const cqlPrefixSearchPromise = (async (): Promise<NormalizedKbArticle[]> => {
      if (!confluenceCtx || terms.length === 0) {
        return [];
      }

      const linkedSpaceKeys = await resolveLinkedKbSpaceKeys({
        cleanBaseUrl,
        serviceDeskId,
        authCtx,
      });

      if (linkedSpaceKeys.length === 0) {
        return [];
      }

      const quotedSpaces = linkedSpaceKeys
        .map((k) => `"${escapeCqlTerm(k)}"`)
        .filter((k) => k !== '""')
        .join(", ");

      if (!quotedSpaces) {
        return [];
      }

      const spaceClause = `space IN (${quotedSpaces})`;
      const cqlResults = await executeScopedConfluenceCqlSearch({
        wikiBaseUrl: confluenceCtx.wikiBaseUrl,
        wikiAuthHeader: confluenceCtx.wikiAuthHeader,
        scopeClause: spaceClause,
        terms,
        compoundTerms,
        limit: 15,
      });

      return normalizeCqlResults({
        cqlResults,
        serviceDeskId,
        requestedServiceDeskId,
      });
    })();

    const [rawJsmResults, cqlPrefixArticles] = await Promise.all([
      jsmSearchPromise,
      cqlPrefixSearchPromise,
    ]);

    // 4. Format, deduplicate, and merge JSM + CQL prefix articles
    const mergedById = new Map<string, NormalizedKbArticle>();

    for (const item of rawJsmResults) {
      const pageId = String(item.source?.pageId || item.id || "");
      if (!pageId || mergedById.has(pageId)) continue;

      if (
        isComplianceOrRestricted({
          title: item.title,
          source: item.source,
          spaceKey: item.source?.spaceKey || item.spaceKey,
          spaceName: item.spaceName,
        })
      ) {
        continue;
      }

      mergedById.set(pageId, {
        id: pageId,
        title: cleanSnippetText(item.title),
        excerpt: cleanSnippetText(item.excerpt),
        source: {
          pageId,
          spaceKey: item.source?.spaceKey,
          type: item.source?.type || "confluence",
        },
        spaceKey: item.source?.spaceKey,
        portalUrl: buildPortalArticleUrl(
          pageId,
          serviceDeskId,
          requestedServiceDeskId,
        ),
        content: item.content,
      });
    }

    for (const cqlArticle of cqlPrefixArticles) {
      const existing = mergedById.get(cqlArticle.id);
      if (!existing) {
        mergedById.set(cqlArticle.id, cqlArticle);
      } else if (!existing.excerpt && cqlArticle.excerpt) {
        mergedById.set(cqlArticle.id, {
          ...existing,
          excerpt: cqlArticle.excerpt,
        });
      }
    }

    const mergedList = Array.from(mergedById.values());
    const rankedArticles = mergedList
      .map((article, idx) => ({
        article,
        score: scoreArticleRelevance(
          article,
          sanitizedText,
          rankingTerms,
          idx,
        ),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 15)
      .map((entry) => entry.article);

    return NextResponse.json({
      results: rankedArticles,
      serviceDeskId,
      source: "jsm-service-desk-knowledgebase",
    });
  } catch (error) {
    console.error("Error fetching knowledge base articles via JSM API:", error);
    return NextResponse.json({ results: [] });
  }
}
