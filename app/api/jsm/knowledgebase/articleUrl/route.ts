import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { getConfluenceFolderLockContext } from "@/lib/confluence-folders";

export const dynamic = "force-dynamic";

const NON_IMAGE_EXTENSIONS =
  /\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|rar|7z|tar|gz|txt|rtf|msg|eml|mp4|mov|avi|mp3|wav)$/i;

interface ParsedHtmlAttr {
  name: string;
  nameLower: string;
  value: string;
  hasValue: boolean;
}

function decodeHtmlEntities(value: string): string {
  let result = value;
  for (let i = 0; i < 3 && /&(?:amp|#38|#x26|quot|#39|apos);/i.test(result); i++) {
    result = result
      .replace(/&(?:amp|#38|#x26);/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
  }
  return result;
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function parseHtmlTagAttributes(rawInner: string): {
  attrs: ParsedHtmlAttr[];
  selfClosing: boolean;
} {
  const selfClosing = /\/\s*$/.test(rawInner);
  const cleaned = selfClosing ? rawInner.replace(/\/\s*$/, "") : rawInner;
  const attrs: ParsedHtmlAttr[] = [];
  const attrRegex =
    /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(cleaned)) !== null) {
    const name = match[1];
    const hasValue =
      match[2] !== undefined || match[3] !== undefined || match[4] !== undefined;
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.push({
      name,
      nameLower: name.toLowerCase(),
      value: hasValue ? decodeHtmlEntities(rawVal) : "",
      hasValue,
    });
  }

  return { attrs, selfClosing };
}

function serializeHtmlTag(
  tagName: string,
  attrs: ParsedHtmlAttr[],
  selfClosing: boolean
): string {
  const serialized = attrs
    .map((attr) =>
      attr.hasValue
        ? `${attr.name}="${escapeHtmlAttr(attr.value)}"`
        : attr.name
    )
    .join(" ");
  const suffix = selfClosing ? " />" : ">";
  return serialized ? `<${tagName} ${serialized}${suffix}` : `<${tagName}${suffix}`;
}

function resolveConfluenceUrl(rawUrl: string, cleanBaseUrl: string): string {
  const decoded = decodeHtmlEntities(rawUrl).trim();
  if (!decoded) return "";
  if (/^(?:data|blob|javascript|mailto|tel):/i.test(decoded) || decoded.startsWith("#")) {
    return decoded;
  }
  if (decoded.startsWith("/api/jsm/knowledgebase/image")) {
    return decoded;
  }
  if (decoded.startsWith("//")) {
    return `https:${decoded}`;
  }
  if (decoded.startsWith("/")) {
    if (
      decoded.startsWith("/download/") ||
      decoded.startsWith("/s/") ||
      decoded.startsWith("/plugins/") ||
      decoded.startsWith("/rest/api/")
    ) {
      return `${cleanBaseUrl}/wiki${decoded}`;
    }
    return `${cleanBaseUrl}${decoded}`;
  }
  if (
    !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(decoded) &&
    (decoded.startsWith("download/") || decoded.startsWith("wiki/download/"))
  ) {
    return decoded.startsWith("wiki/")
      ? `${cleanBaseUrl}/${decoded}`
      : `${cleanBaseUrl}/wiki/${decoded}`;
  }
  return decoded;
}

function isProxyableAtlassianUrl(resolvedUrl: string, cleanBaseUrl: string): boolean {
  if (!resolvedUrl || /^(?:data|blob):/i.test(resolvedUrl)) return false;
  if (resolvedUrl.startsWith("/api/jsm/knowledgebase/image")) return false;
  try {
    const parsed = new URL(resolvedUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    const baseHost = new URL(cleanBaseUrl).hostname.toLowerCase();
    return (
      host === baseHost ||
      host.endsWith(".atlassian.net") ||
      host === "api.atlassian.com" ||
      host === "api.media.atlassian.com" ||
      host === "media-cdn.atlassian.com" ||
      host.endsWith(".media.atlassian.com")
    );
  } catch {
    return false;
  }
}

function isLikelyImageResource(url: string, linkedContentType?: string | null): boolean {
  if (linkedContentType) {
    return linkedContentType.trim().toLowerCase().startsWith("image/");
  }
  if (!url) return true;
  try {
    const pathname = decodeURIComponent(new URL(url).pathname);
    if (NON_IMAGE_EXTENSIONS.test(pathname)) {
      return false;
    }
  } catch {
    if (NON_IMAGE_EXTENSIONS.test(url.split(/[?#]/)[0])) {
      return false;
    }
  }
  return true;
}

function toFullResolutionUrl(resolvedUrl: string): string {
  try {
    const u = new URL(resolvedUrl);
    u.pathname = u.pathname.replace(/\/thumbnails\//g, "/attachments/");
    u.searchParams.delete("width");
    u.searchParams.delete("height");
    u.searchParams.delete("maxWidth");
    u.searchParams.delete("maxHeight");
    return u.toString();
  } catch {
    return resolvedUrl;
  }
}

function buildProxyImageUrl(
  rawUrl: string,
  options: {
    cleanBaseUrl: string;
    forceFull?: boolean;
    attId?: string | null;
    pageId?: string | null;
    isImage?: boolean;
  }
): string {
  const { cleanBaseUrl, forceFull = false, attId, pageId, isImage = true } = options;
  let resolved = resolveConfluenceUrl(rawUrl, cleanBaseUrl);
  if (!resolved || resolved.startsWith("/api/jsm/knowledgebase/image")) {
    return resolved;
  }
  const shouldConvertFull = forceFull && isImage;
  if (shouldConvertFull) {
    resolved = toFullResolutionUrl(resolved);
  }

  const params = new URLSearchParams();
  params.set("url", resolved);
  if (pageId && /^\d+$/.test(pageId.trim())) {
    params.set("pageId", pageId.trim());
  }
  if (attId && /^(?:att)?\d+$/.test(attId.trim())) {
    params.set("attId", attId.trim());
  }
  if (shouldConvertFull) {
    params.set("full", "1");
  }
  return `/api/jsm/knowledgebase/image?${params.toString()}`;
}

function rewriteSrcsetValue(
  rawSrcset: string,
  options: {
    cleanBaseUrl: string;
    attId?: string | null;
    pageId?: string | null;
    isImage?: boolean;
  }
): string | null {
  const decoded = decodeHtmlEntities(rawSrcset).trim();
  if (!decoded) return null;

  const entries = decoded
    .split(/,(?=\s*(?:https?:\/\/|\/\/|\/|(?:wiki\/)?download\/))/i)
    .map((s) => s.trim())
    .filter(Boolean);

  if (entries.length === 0) return null;

  const rewritten: string[] = [];
  for (const entry of entries) {
    const match = entry.match(/^(\S+)(?:\s+(\d+(?:\.\d+)?[wx]))?$/i);
    if (!match) {
      return null;
    }
    const [, candidateUrl, descriptor] = match;
    const resolved = resolveConfluenceUrl(candidateUrl, options.cleanBaseUrl);
    const finalUrl = isProxyableAtlassianUrl(resolved, options.cleanBaseUrl)
      ? buildProxyImageUrl(resolved, { ...options, forceFull: false })
      : resolved;
    rewritten.push(descriptor ? `${finalUrl} ${descriptor}` : finalUrl);
  }

  return rewritten.join(", ");
}

function extractInternalConfluencePageLink(
  rawHref: string,
  attrs: ParsedHtmlAttr[],
  cleanBaseUrl: string
): { pageId: string; hash: string } | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (
    !decoded ||
    /^(?:data|blob|javascript|mailto|tel):/i.test(decoded) ||
    decoded.startsWith("#") ||
    decoded.startsWith("/article/") ||
    decoded.startsWith("/api/")
  ) {
    return null;
  }

  const hashIdx = decoded.indexOf("#");
  const hash = hashIdx !== -1 ? decoded.slice(hashIdx + 1).trim() : "";
  const withoutHash = hashIdx !== -1 ? decoded.slice(0, hashIdx).trim() : decoded;

  if (!withoutHash) return null;

  const linkedResourceType = attrs
    .find((a) => a.nameLower === "data-linked-resource-type")
    ?.value?.trim()
    .toLowerCase();
  const linkedResourceId = attrs
    .find((a) => a.nameLower === "data-linked-resource-id")
    ?.value?.trim();

  // Never treat attachments or downloads as article page links
  if (
    linkedResourceType === "attachment" ||
    /(?:\/wiki)?\/download\/(?:attachments|thumbnails)\//i.test(withoutHash)
  ) {
    return null;
  }

  let baseHost: string;
  try {
    baseHost = new URL(cleanBaseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }

  const resolvedHref = resolveConfluenceUrl(withoutHash, cleanBaseUrl);
  let parsed: URL | null = null;
  try {
    parsed = new URL(resolvedHref);
  } catch {
    const isRelative = withoutHash.startsWith("/");
    if (!isRelative) return null;
  }

  if (parsed && parsed.hostname.toLowerCase() !== baseHost) {
    return null;
  }

  // 1. Confluence native data-linked-resource-type="page" metadata
  if (
    (linkedResourceType === "page" || linkedResourceType === "blogpost") &&
    linkedResourceId &&
    /^\d+$/.test(linkedResourceId)
  ) {
    return { pageId: linkedResourceId, hash };
  }

  if (!parsed) return null;

  // 2. Standard Confluence Cloud page URL: /wiki/spaces/{KEY}/pages/{pageId}/...
  const spacesPageMatch = parsed.pathname.match(
    /(?:^|\/wiki)\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/i
  );
  if (spacesPageMatch?.[1]) {
    return { pageId: spacesPageMatch[1], hash };
  }

  // 3. Legacy Confluence viewpage.action?pageId={pageId}
  if (/(?:^|\/wiki)\/pages\/viewpage\.action$/i.test(parsed.pathname)) {
    const queryPageId = parsed.searchParams.get("pageId")?.trim();
    if (queryPageId && /^\d+$/.test(queryPageId)) {
      return { pageId: queryPageId, hash };
    }
  }

  // 4. JSM Customer Portal KB URL: /servicedesk/customer/portal/{deskId}/article/{pageId}
  const portalArticleMatch = parsed.pathname.match(
    /\/servicedesk\/customer\/(?:portal\/\d+\/article|kb\/view)\/(\d+)(?:\/|$)/i
  );
  if (portalArticleMatch?.[1]) {
    return { pageId: portalArticleMatch[1], hash };
  }

  return null;
}

function rewriteConfluenceArticleHtml(
  rawHtml: string,
  cleanBaseUrl: string,
  articleId: string,
  serviceDeskId?: string | null
): string {
  let html = rawHtml;

  // 1. Rewrite all <img ...> tags accurately regardless of attribute order
  html = html.replace(/<img\b([^>]*)>/gi, (fullMatch: string, rawInner: string) => {
    const { attrs, selfClosing } = parseHtmlTagAttributes(rawInner);
    if (attrs.length === 0) return fullMatch;

    const getAttr = (nameLower: string): string | undefined =>
      attrs.find((a) => a.nameLower === nameLower)?.value;

    const setAttr = (name: string, value: string) => {
      const lower = name.toLowerCase();
      const existing = attrs.find((a) => a.nameLower === lower);
      if (existing) {
        existing.value = value;
        existing.hasValue = true;
      } else {
        attrs.push({ name, nameLower: lower, value, hasValue: true });
      }
    };

    const removeAttr = (nameLower: string) => {
      const idx = attrs.findIndex((a) => a.nameLower === nameLower);
      if (idx !== -1) attrs.splice(idx, 1);
    };

    const rawSrc = getAttr("src") || "";
    const rawDataImageSrc = getAttr("data-image-src") || "";
    const rawDataOriginalSrc = getAttr("data-original-src") || "";
    const rawDataSrc = getAttr("data-src") || "";
    const rawSrcset = getAttr("srcset") || "";

    const linkedResourceId = getAttr("data-linked-resource-id");
    const linkedResourceType = getAttr("data-linked-resource-type");
    const linkedContentType = getAttr("data-linked-resource-content-type");
    const defaultAlias = getAttr("data-linked-resource-default-alias") || "";

    const urlForContainerScan = rawDataImageSrc || rawDataOriginalSrc || rawSrc || rawDataSrc;
    const containerFromUrl = urlForContainerScan.match(
      /\/download\/(?:attachments|thumbnails)\/(\d+)\//i
    )?.[1];
    const containerId =
      getAttr("data-linked-resource-container-id") ||
      containerFromUrl ||
      (linkedResourceId ? articleId : undefined);

    const isPlaceholderSrc =
      !rawSrc ||
      rawSrc === "about:blank" ||
      (/^data:image\/(?:gif|svg\+xml)/i.test(rawSrc) &&
        Boolean(rawDataImageSrc || rawDataOriginalSrc || rawDataSrc));

    let effectiveSrc = isPlaceholderSrc
      ? rawDataImageSrc || rawDataOriginalSrc || rawDataSrc || rawSrc
      : rawSrc;

    // Synthesize official REST download URL if src is completely absent on an attachment macro
    if (
      !effectiveSrc &&
      linkedResourceId &&
      containerId &&
      (!linkedResourceType || linkedResourceType === "attachment")
    ) {
      const normalizedAttId = linkedResourceId.startsWith("att")
        ? linkedResourceId
        : `att${linkedResourceId}`;
      effectiveSrc = `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
        containerId
      )}/child/attachment/${encodeURIComponent(normalizedAttId)}/download`;
    }

    const resolvedSrc = effectiveSrc
      ? resolveConfluenceUrl(effectiveSrc, cleanBaseUrl)
      : "";
    const fullCandidate = rawDataImageSrc || rawDataOriginalSrc || effectiveSrc;
    const resolvedFull = fullCandidate
      ? resolveConfluenceUrl(fullCandidate, cleanBaseUrl)
      : resolvedSrc;

    const isImage = isLikelyImageResource(
      resolvedFull || defaultAlias,
      linkedContentType
    );

    let modified = false;

    if (resolvedSrc && isProxyableAtlassianUrl(resolvedSrc, cleanBaseUrl)) {
      const normalProxied = buildProxyImageUrl(resolvedSrc, {
        cleanBaseUrl,
        forceFull: false,
        attId: linkedResourceId,
        pageId: containerId,
        isImage,
      });
      const fullProxied = buildProxyImageUrl(resolvedFull || resolvedSrc, {
        cleanBaseUrl,
        forceFull: isImage,
        attId: linkedResourceId,
        pageId: containerId,
        isImage,
      });
      setAttr("src", normalProxied);
      setAttr("data-full-src", fullProxied);
      modified = true;
    } else if (isPlaceholderSrc && resolvedSrc) {
      setAttr("src", resolvedSrc);
      modified = true;
    }

    for (const dataAttr of ["data-image-src", "data-original-src", "data-src"] as const) {
      const val = getAttr(dataAttr);
      if (val) {
        const resolvedDataUrl = resolveConfluenceUrl(val, cleanBaseUrl);
        if (isProxyableAtlassianUrl(resolvedDataUrl, cleanBaseUrl)) {
          setAttr(
            dataAttr,
            buildProxyImageUrl(resolvedDataUrl, {
              cleanBaseUrl,
              forceFull: isImage,
              attId: linkedResourceId,
              pageId: containerId,
              isImage,
            })
          );
          modified = true;
        }
      }
    }

    if (rawSrcset) {
      const rewrittenSrcset = rewriteSrcsetValue(rawSrcset, {
        cleanBaseUrl,
        attId: linkedResourceId,
        pageId: containerId,
        isImage,
      });
      if (rewrittenSrcset) {
        setAttr("srcset", rewrittenSrcset);
      } else {
        removeAttr("srcset");
      }
      modified = true;
    }

    return modified ? serializeHtmlTag("img", attrs, selfClosing) : fullMatch;
  });

  // 2. Rewrite <source ... srcset="..."> tags inside <picture> blocks
  html = html.replace(/<source\b([^>]*)>/gi, (fullMatch: string, rawInner: string) => {
    const { attrs, selfClosing } = parseHtmlTagAttributes(rawInner);
    const srcsetAttr = attrs.find((a) => a.nameLower === "srcset");
    if (!srcsetAttr?.value) return fullMatch;

    const rewritten = rewriteSrcsetValue(srcsetAttr.value, {
      cleanBaseUrl,
      isImage: true,
    });
    if (rewritten) {
      srcsetAttr.value = rewritten;
      return serializeHtmlTag("source", attrs, selfClosing);
    }
    return fullMatch;
  });

  // 3. Rewrite Confluence attachment links, internal cross-linked KB articles, and external links
  const cleanDeskId = serviceDeskId?.trim() || "";
  html = html.replace(/<a\b([^>]*)>/gi, (fullMatch: string, rawInner: string) => {
    const { attrs, selfClosing } = parseHtmlTagAttributes(rawInner);
    const hrefAttr = attrs.find((a) => a.nameLower === "href");
    if (!hrefAttr?.value) return fullMatch;

    const setAttr = (name: string, value: string) => {
      const lower = name.toLowerCase();
      const existing = attrs.find((a) => a.nameLower === lower);
      if (existing) {
        existing.value = value;
        existing.hasValue = true;
      } else {
        attrs.push({ name, nameLower: lower, value, hasValue: true });
      }
    };

    const removeAttr = (nameLower: string) => {
      const idx = attrs.findIndex((a) => a.nameLower === nameLower);
      if (idx !== -1) attrs.splice(idx, 1);
    };

    // 3a. Confluence attachment / thumbnail links -> internal image/attachment proxy
    if (/(?:\/wiki)?\/download\/(?:attachments|thumbnails)\//i.test(hrefAttr.value)) {
      const resolvedHref = resolveConfluenceUrl(hrefAttr.value, cleanBaseUrl);
      if (!isProxyableAtlassianUrl(resolvedHref, cleanBaseUrl)) {
        return fullMatch;
      }

      const linkedResourceId = attrs.find(
        (a) => a.nameLower === "data-linked-resource-id"
      )?.value;
      const containerFromUrl = resolvedHref.match(
        /\/download\/(?:attachments|thumbnails)\/(\d+)\//i
      )?.[1];
      const containerId =
        attrs.find((a) => a.nameLower === "data-linked-resource-container-id")?.value ||
        containerFromUrl;

      // For anchor clicks/downloads, always point to the full attachment rather than a thumbnail
      hrefAttr.value = buildProxyImageUrl(resolvedHref, {
        cleanBaseUrl,
        forceFull: true,
        attId: linkedResourceId,
        pageId: containerId,
        isImage: true,
      });

      return serializeHtmlTag("a", attrs, selfClosing);
    }

    // 3b. Cross-linked internal Confluence / JSM KB articles -> in-portal /article/{pageId} route
    const internalArticle = extractInternalConfluencePageLink(
      hrefAttr.value,
      attrs,
      cleanBaseUrl
    );
    if (internalArticle) {
      if (internalArticle.pageId === articleId && internalArticle.hash) {
        hrefAttr.value = `#${internalArticle.hash}`;
      } else {
        const deskQuery = cleanDeskId
          ? `?serviceDeskId=${encodeURIComponent(cleanDeskId)}`
          : "";
        const hashSuffix = internalArticle.hash ? `#${internalArticle.hash}` : "";
        hrefAttr.value = `/article/${encodeURIComponent(
          internalArticle.pageId
        )}${deskQuery}${hashSuffix}`;
        setAttr("data-portal-article-id", internalArticle.pageId);
      }

      // Keep navigation inside the portal instead of popping a separate tab unless user Cmd/Ctrl-clicks
      const targetVal = attrs.find((a) => a.nameLower === "target")?.value?.toLowerCase();
      if (targetVal === "_blank") {
        removeAttr("target");
      }

      return serializeHtmlTag("a", attrs, selfClosing);
    }

    // 3c. External HTTP(S) links -> ensure safe new-tab behavior
    const trimmedHref = decodeHtmlEntities(hrefAttr.value).trim();
    if (/^https?:\/\//i.test(trimmedHref)) {
      setAttr("target", "_blank");
      setAttr("rel", "noopener noreferrer");
      return serializeHtmlTag("a", attrs, selfClosing);
    }

    return fullMatch;
  });

  return html;
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const articleId = searchParams.get("articleId");
    const serviceDeskId = searchParams.get("serviceDeskId");

    if (!articleId) {
      return NextResponse.json({ error: "articleId is missing" }, { status: 400 });
    }

    // Determine target site dynamically from active user session (Prod vs Sandbox),
    // falling back to JIRA_BASE_URL from environment variables.
    const session = await auth();
    const rawBaseUrl =
      session?.siteUrl ||
      process.env.JIRA_BASE_URL ||
      "";

    const { JIRA_USER_EMAIL, JIRA_API_TOKEN } = process.env;

    if (!rawBaseUrl || !JIRA_USER_EMAIL || !JIRA_API_TOKEN) {
      return NextResponse.json({
        error: "System Account credentials or target site URL are missing.",
        message: "To render Knowledge Base articles natively, please ensure JIRA_API_TOKEN and JIRA_USER_EMAIL are set in your environment."
      }, { status: 501 });
    }

    const cleanBaseUrl = rawBaseUrl.trim().replace(/\/+$/, "").replace(/\/wiki$/, "");
    const basicAuthHeader = `Basic ${Buffer.from(`${JIRA_USER_EMAIL.trim()}:${JIRA_API_TOKEN.trim()}`).toString("base64")}`;

    // Check if Confluence Folder Lock is active
    const folderLock = getConfluenceFolderLockContext(serviceDeskId);
    if (folderLock.isLocked && folderLock.folderIds.length === 0) {
      return NextResponse.json(
        {
          error: "Access restricted: No Confluence Knowledge Base folders are currently enabled.",
          status: 403,
        },
        { status: 403 }
      );
    }

    // Confluence API using Basic Auth
    // Expand body.view for content, metadata.labels to parse rt-* labels, plus version, history, space, ancestors
    const apiUrl = `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(articleId)}?expand=body.view,metadata.labels,version,history.lastUpdated,space,ancestors`;

    const response = await fetch(apiUrl, {
      method: "GET",
      headers: {
        Authorization: basicAuthHeader,
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      console.error(`Failed to fetch Confluence article (${articleId}) from ${cleanBaseUrl}. Status:`, response.status);
      const err = await response.text();

      let detailedMsg = `Confluence rejected the request on ${cleanBaseUrl} with Status ${response.status}.`;
      if (response.status === 404) {
        detailedMsg += ` The article (ID: ${articleId}) was not found on ${cleanBaseUrl}, or the account (${JIRA_USER_EMAIL}) does not have permission to view it.`;
      } else if (response.status === 401 || response.status === 403) {
        detailedMsg += ` Authentication failed or access was denied for account (${JIRA_USER_EMAIL}). Please verify your API token and Confluence permissions.`;
      }

      return NextResponse.json({ 
        error: detailedMsg,
        status: response.status, 
        atlassianError: err,
        requestedSite: cleanBaseUrl
      }, { status: response.status });
    }

    const data = await response.json();

    // Enforce Confluence Folder Lock if configured
    if (folderLock.isLocked && folderLock.folderIds.length > 0) {
      const allowedSet = new Set(folderLock.folderIds.map(String));
      const v1Ancestors: Array<{ id?: string | number }> = Array.isArray(data.ancestors)
        ? data.ancestors
        : [];

      let isAllowed =
        allowedSet.has(String(articleId)) ||
        v1Ancestors.some((ancestor) => ancestor?.id && allowedSet.has(String(ancestor.id)));

      // Fallback check via Confluence v2 ancestors API & CQL (in case v1 `ancestors` omitted `type: "folder"` nodes)
      if (!isAllowed) {
        try {
          const v2Res = await fetch(
            `${cleanBaseUrl}/wiki/api/v2/pages/${encodeURIComponent(articleId)}/ancestors`,
            {
              method: "GET",
              headers: {
                Authorization: basicAuthHeader,
                Accept: "application/json",
              },
            }
          );
          if (v2Res.ok) {
            const v2Data = await v2Res.json();
            const v2Ancestors: Array<{ id?: string | number }> = Array.isArray(v2Data?.results)
              ? v2Data.results
              : [];
            isAllowed = v2Ancestors.some(
              (ancestor) => ancestor?.id && allowedSet.has(String(ancestor.id))
            );
          }
        } catch {
          // Proceed to CQL verification fallback if v2 endpoint is unavailable
        }
      }

      if (!isAllowed && /^\d+$/.test(String(articleId))) {
        try {
          const folderList = folderLock.folderIds.join(", ");
          const verifyCql = `id = ${articleId} AND (ancestor IN (${folderList}) OR id IN (${folderList}))`;
          const cqlVerifyRes = await fetch(
            `${cleanBaseUrl}/wiki/rest/api/search?cql=${encodeURIComponent(verifyCql)}&limit=1`,
            {
              method: "GET",
              headers: {
                Authorization: basicAuthHeader,
                Accept: "application/json",
              },
            }
          );
          if (cqlVerifyRes.ok) {
            const cqlVerifyData = await cqlVerifyRes.json();
            if (Array.isArray(cqlVerifyData?.results) && cqlVerifyData.results.length > 0) {
              isAllowed = true;
            }
          }
        } catch {
          // Ignore network error on fallback check
        }
      }

      if (!isAllowed) {
        return NextResponse.json(
          {
            error: "This article is outside the authorized Confluence Knowledge Base folders for this portal.",
            status: 403,
          },
          { status: 403 }
        );
      }
    }

    let htmlContent = data.body?.view?.value || "<p>No content available.</p>";
    const title = data.title || "Knowledge Base Article";

    // --- REWRITE IMAGE, ATTACHMENT & CROSS-ARTICLE URLS FOR INTERNAL PORTAL ---
    htmlContent = rewriteConfluenceArticleHtml(
      htmlContent,
      cleanBaseUrl,
      String(articleId),
      serviceDeskId
    );

    // Scan Confluence labels for an rt-{id} tag (e.g. 'rt-45')
    let mappedRequestTypeId = null;
    const labels = data.metadata?.labels?.results || [];
    for (const label of labels) {
      if (label.name && label.name.startsWith("rt-")) {
        mappedRequestTypeId = label.name.substring(3);
        break;
      }
    }

    // Extract additional metadata
    const lastModified = data.version?.when || data.history?.lastUpdated?.when || null;
    const author = data.version?.by?.displayName || data.history?.lastUpdated?.by?.displayName || null;
    const spaceName = data.space?.name || null;
    const spaceKey = data.space?.key || null;

    // Return the HTML content, title, mapping, baseUrl, and metadata as JSON
    return NextResponse.json({
      title,
      htmlContent,
      mappedRequestTypeId,
      baseUrl: cleanBaseUrl,
      lastModified,
      author,
      spaceName,
      spaceKey,
    });
  } catch (error) {
    console.error("Error generating knowledge base article URL:", error);
    return NextResponse.json(
      { error: "Failed to generate article URL" },
      { status: 500 }
    );
  }
}
