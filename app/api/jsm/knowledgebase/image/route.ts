import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";

export const dynamic = "force-dynamic";

const NON_IMAGE_EXTENSIONS =
  /\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|rar|7z|tar|gz|txt|rtf|msg|eml|mp4|mov|avi|mp3|wav)$/i;

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
  ".xls": "application/vnd.ms-excel",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".zip": "application/zip",
  ".txt": "text/plain; charset=utf-8",
  ".rtf": "application/rtf",
};

interface UpstreamBinaryResult {
  ok: boolean;
  status: number;
  buffer?: ArrayBuffer;
  contentType?: string;
  filename?: string;
}

const inFlightImageFetches = new Map<string, Promise<UpstreamBinaryResult>>();

function decodeHtmlEntities(value: string): string {
  let result = value;
  for (let i = 0; i < 3 && /&(?:amp|#38|#x26);/i.test(result); i++) {
    result = result.replace(/&(?:amp|#38|#x26);/gi, "&");
  }
  return result;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeTargetUrl(rawUrl: string, cleanBaseUrl: string): string {
  const decoded = decodeHtmlEntities(rawUrl).trim();
  if (!decoded) return "";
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

function isLikelyImageResource(url: string): boolean {
  try {
    const pathname = safeDecodeURIComponent(new URL(url).pathname);
    return !NON_IMAGE_EXTENSIONS.test(pathname);
  } catch {
    return !NON_IMAGE_EXTENSIONS.test(url.split(/[?#]/)[0]);
  }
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

function isAllowedInitialHost(parsedUrl: URL, baseHost: string): boolean {
  const allowLocalHttp =
    baseHost === "localhost" || baseHost === "127.0.0.1";
  if (
    parsedUrl.protocol !== "https:" &&
    !(allowLocalHttp && parsedUrl.protocol === "http:")
  ) {
    return false;
  }

  const host = parsedUrl.hostname.toLowerCase();
  return (
    host === baseHost ||
    host.endsWith(".atlassian.net") ||
    host === "api.atlassian.com" ||
    host === "api.media.atlassian.com" ||
    host === "media-cdn.atlassian.com" ||
    host.endsWith(".media.atlassian.com")
  );
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "[::1]" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const match172 = host.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function isAtlassianLoginRedirect(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  return (
    host === "id.atlassian.com" ||
    host === "auth.atlassian.com" ||
    path === "/login" ||
    path.startsWith("/login/") ||
    path.includes("/seraph/login")
  );
}

function sniffMimeType(
  buffer: ArrayBuffer,
  upstreamContentType: string,
  hintUrl: string
): string {
  const cleanType = upstreamContentType.split(";")[0].trim().toLowerCase();
  if (
    cleanType &&
    cleanType !== "application/octet-stream" &&
    cleanType !== "binary/octet-stream"
  ) {
    return upstreamContentType;
  }

  const bytes = new Uint8Array(buffer.slice(0, 64));
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  if (bytes.length > 0) {
    const headText = new TextDecoder("utf-8", { fatal: false })
      .decode(new Uint8Array(buffer.slice(0, 256)))
      .trimStart();
    if (
      headText.startsWith("<svg") ||
      (headText.startsWith("<?xml") && headText.includes("<svg"))
    ) {
      return "image/svg+xml";
    }
  }

  try {
    const pathname = safeDecodeURIComponent(new URL(hintUrl).pathname).toLowerCase();
    const extMatch = pathname.match(/\.[a-z0-9]+$/);
    if (extMatch && EXTENSION_MIME_MAP[extMatch[0]]) {
      return EXTENSION_MIME_MAP[extMatch[0]];
    }
  } catch {
    // ignore URL parse error
  }

  return upstreamContentType || "application/octet-stream";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchConfluenceBinary(
  targetUrl: string,
  basicAuthHeader: string,
  baseHost: string,
  hintUrl: string
): Promise<UpstreamBinaryResult> {
  const MAX_RETRIES = 2;
  const MAX_REDIRECTS = 5;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let currentUrl = targetUrl;
    let lastStatus = 502;
    let shouldRetry = false;
    let retryDelayMs = 350 * (attempt + 1);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let currentParsed: URL;
      try {
        currentParsed = new URL(currentUrl);
      } catch {
        return { ok: false, status: 400 };
      }

      const currentHost = currentParsed.hostname.toLowerCase();
      const hasPresignedQuery =
        currentParsed.searchParams.has("token") ||
        currentParsed.searchParams.has("X-Amz-Signature") ||
        currentParsed.searchParams.has("Signature");

      const sendBasicAuth =
        (currentHost === baseHost || currentHost.endsWith(".atlassian.net")) &&
        !hasPresignedQuery;

      const headers: Record<string, string> = {
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      };
      if (sendBasicAuth) {
        headers.Authorization = basicAuthHeader;
        headers["X-Atlassian-Token"] = "no-check";
      }

      const res = await fetch(currentUrl, {
        method: "GET",
        headers,
        redirect: "manual",
      });

      if (
        res.status === 301 ||
        res.status === 302 ||
        res.status === 303 ||
        res.status === 307 ||
        res.status === 308
      ) {
        const location = res.headers.get("location");
        if (!location) {
          return { ok: false, status: res.status };
        }
        let nextParsed: URL;
        try {
          nextParsed = new URL(location, currentUrl);
        } catch {
          return { ok: false, status: 502 };
        }

        if (nextParsed.protocol !== "https:" || isPrivateOrBlockedHost(nextParsed.hostname)) {
          return { ok: false, status: 403 };
        }
        if (isAtlassianLoginRedirect(nextParsed)) {
          return { ok: false, status: 401 };
        }

        currentUrl = nextParsed.toString();
        continue;
      }

      if (
        (res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504) &&
        attempt < MAX_RETRIES
      ) {
        const retryAfter = Number(res.headers.get("retry-after"));
        if (!Number.isNaN(retryAfter) && retryAfter > 0 && retryAfter <= 4) {
          retryDelayMs = retryAfter * 1000;
        }
        lastStatus = res.status;
        shouldRetry = true;
        break;
      }

      if (!res.ok) {
        return { ok: false, status: res.status };
      }

      const rawContentType = res.headers.get("content-type") || "";
      if (rawContentType.toLowerCase().includes("text/html")) {
        // Login page or Confluence HTML error returned with HTTP 200
        return { ok: false, status: 401 };
      }

      const buffer = await res.arrayBuffer();
      if (buffer.byteLength === 0) {
        return { ok: false, status: 404 };
      }

      return {
        ok: true,
        status: 200,
        buffer,
        contentType: sniffMimeType(buffer, rawContentType, hintUrl),
      };
    }

    if (shouldRetry) {
      await sleep(retryDelayMs);
      continue;
    }

    return { ok: false, status: lastStatus };
  }

  return { ok: false, status: 502 };
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const rawImageUrl = searchParams.get("url");

    if (!rawImageUrl) {
      return new NextResponse("Image URL is missing", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const session = await auth();
    const rawBaseUrl = session?.siteUrl || process.env.JIRA_BASE_URL || "";
    const { JIRA_USER_EMAIL, JIRA_API_TOKEN } = process.env;

    if (!rawBaseUrl || !JIRA_USER_EMAIL || !JIRA_API_TOKEN) {
      return new NextResponse("System Account API token is missing.", {
        status: 501,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const cleanBaseUrl = rawBaseUrl
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/wiki$/, "");

    let baseHost: string;
    try {
      baseHost = new URL(cleanBaseUrl).hostname.toLowerCase();
    } catch {
      return new NextResponse("Invalid configured JIRA_BASE_URL", {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const normalizedUrl = normalizeTargetUrl(rawImageUrl, cleanBaseUrl);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedUrl);
    } catch {
      return new NextResponse("Invalid image URL", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (!isAllowedInitialHost(parsedUrl, baseHost)) {
      return new NextResponse("Unauthorized image domain", {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const isFull =
      searchParams.get("full") === "1" || searchParams.get("full") === "true";
    const forceDownload =
      searchParams.get("download") === "1" ||
      searchParams.get("download") === "true";
    const preferRest = searchParams.get("fallback") === "1";
    const paramPageId = searchParams.get("pageId")?.trim();
    const paramAttId = searchParams.get("attId")?.trim();
    const paramFilename = searchParams.get("filename")?.trim();

    const basicAuthHeader = `Basic ${Buffer.from(
      `${JIRA_USER_EMAIL.trim()}:${JIRA_API_TOKEN.trim()}`
    ).toString("base64")}`;

    const dedupeKey = `${cleanBaseUrl}::${normalizedUrl}::full=${isFull ? 1 : 0}::rest=${
      preferRest ? 1 : 0
    }::p=${paramPageId || ""}::a=${paramAttId || ""}::fn=${paramFilename || ""}`;

    let pending = inFlightImageFetches.get(dedupeKey);
    if (!pending) {
      pending = resolveImageWithFallbacks({
        normalizedUrl,
        parsedUrl,
        cleanBaseUrl,
        baseHost,
        basicAuthHeader,
        isFull,
        preferRest,
        paramPageId,
        paramAttId,
        paramFilename,
      }).finally(() => {
        inFlightImageFetches.delete(dedupeKey);
      });
      inFlightImageFetches.set(dedupeKey, pending);
    }

    const result = await pending;

    if (!result.ok || !result.buffer) {
      console.error(
        `Failed to fetch Confluence image (${normalizedUrl}). Final status:`,
        result.status
      );
      return new NextResponse("Failed to fetch image", {
        status: result.status || 502,
        headers: { "Cache-Control": "no-store" },
      });
    }

    let finalContentType = result.contentType || "application/octet-stream";
    const finalFilename = paramFilename || result.filename;
    if (
      finalFilename &&
      (finalContentType === "application/octet-stream" ||
        finalContentType === "binary/octet-stream")
    ) {
      const extMatch = finalFilename.toLowerCase().match(/\.[a-z0-9]+$/);
      if (extMatch && EXTENSION_MIME_MAP[extMatch[0]]) {
        finalContentType = EXTENSION_MIME_MAP[extMatch[0]];
      }
    }

    const responseHeaders: Record<string, string> = {
      "Content-Type": finalContentType,
      "Cache-Control": "private, max-age=3600, stale-while-revalidate=86400",
    };

    if (finalFilename) {
      const asciiSafe = finalFilename
        .replace(/["\\\r\n]/g, "_")
        .replace(/[^\x20-\x7E]/g, "_");
      const isInlineCapable =
        !forceDownload &&
        (finalContentType.startsWith("image/") ||
          finalContentType.startsWith("application/pdf"));
      const dispositionType = isInlineCapable ? "inline" : "attachment";
      responseHeaders["Content-Disposition"] =
        `${dispositionType}; filename="${asciiSafe}"; filename*=UTF-8''${encodeURIComponent(
          finalFilename
        )}`;
    }

    return new NextResponse(result.buffer, {
      headers: responseHeaders,
    });
  } catch (error) {
    console.error("Error proxying image:", error);
    return new NextResponse("Internal Server Error", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

async function resolveImageWithFallbacks(params: {
  normalizedUrl: string;
  parsedUrl: URL;
  cleanBaseUrl: string;
  baseHost: string;
  basicAuthHeader: string;
  isFull: boolean;
  preferRest: boolean;
  paramPageId?: string;
  paramAttId?: string;
  paramFilename?: string;
}): Promise<UpstreamBinaryResult> {
  const {
    normalizedUrl,
    parsedUrl,
    cleanBaseUrl,
    baseHost,
    basicAuthHeader,
    isFull,
    preferRest,
    paramPageId,
    paramAttId,
    paramFilename,
  } = params;

  const isImage = isLikelyImageResource(normalizedUrl);
  const fullUrl = isImage ? toFullResolutionUrl(normalizedUrl) : normalizedUrl;
  const primaryUrl = isFull && isImage ? fullUrl : normalizedUrl;

  const pathMatch = parsedUrl.pathname.match(
    /\/download\/(?:attachments|thumbnails)\/(\d+)\/([^/?#]+)/i
  );
  const extractedPageId = pathMatch?.[1];
  const extractedFilename =
    paramFilename ||
    (pathMatch?.[2] ? safeDecodeURIComponent(pathMatch[2]) : undefined);

  const effectivePageId =
    (paramPageId && /^\d+$/.test(paramPageId) ? paramPageId : undefined) ||
    extractedPageId;
  const effectiveAttId =
    paramAttId && /^(?:att)?\d+$/.test(paramAttId) ? paramAttId : undefined;

  const tried = new Set<string>();
  let lastFailure: UpstreamBinaryResult = { ok: false, status: 404 };
  let discoveredFilename = extractedFilename;

  const tryCandidate = async (candidateUrl: string): Promise<UpstreamBinaryResult | null> => {
    if (!candidateUrl || tried.has(candidateUrl)) return null;
    tried.add(candidateUrl);
    const res = await fetchConfluenceBinary(
      candidateUrl,
      basicAuthHeader,
      baseHost,
      discoveredFilename ? `https://portal.local/${encodeURIComponent(discoveredFilename)}` : normalizedUrl
    );
    if (res.ok) {
      return { ...res, filename: discoveredFilename };
    }
    lastFailure = res;
    return null;
  };

  let restTried = false;
  const tryRestAttachmentDownload = async (): Promise<UpstreamBinaryResult | null> => {
    if (restTried || !effectivePageId) return null;
    restTried = true;

    // 1. Direct REST v1 attachment binary download if attachment ID is known
    if (effectiveAttId) {
      const attWithPrefix = effectiveAttId.startsWith("att")
        ? effectiveAttId
        : `att${effectiveAttId}`;
      const restDownloadUrl = `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
        effectivePageId
      )}/child/attachment/${encodeURIComponent(attWithPrefix)}/download`;

      const directHit = await tryCandidate(restDownloadUrl);
      if (directHit) return directHit;

      const numericAttId = effectiveAttId.replace(/^att/, "");
      if (numericAttId !== attWithPrefix) {
        const numericHit = await tryCandidate(
          `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
            effectivePageId
          )}/child/attachment/${encodeURIComponent(numericAttId)}/download`
        );
        if (numericHit) return numericHit;
      }
    }

    // 2. Lookup attachment metadata by filename via REST v1 when attachment ID wasn't embedded or changed
    if (extractedFilename) {
      try {
        const lookupUrl = `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
          effectivePageId
        )}/child/attachment?filename=${encodeURIComponent(extractedFilename)}&limit=1`;

        const metaRes = await fetch(lookupUrl, {
          method: "GET",
          headers: {
            Authorization: basicAuthHeader,
            Accept: "application/json",
            "X-Atlassian-Token": "no-check",
          },
        });

        if (metaRes.ok) {
          const metaData = await metaRes.json();
          const firstAttachment = Array.isArray(metaData?.results)
            ? metaData.results[0]
            : undefined;

          if (typeof firstAttachment?.title === "string" && firstAttachment.title) {
            discoveredFilename = firstAttachment.title;
          }

          if (firstAttachment?.id) {
            const byResolvedId = await tryCandidate(
              `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
                effectivePageId
              )}/child/attachment/${encodeURIComponent(String(firstAttachment.id))}/download`
            );
            if (byResolvedId) return byResolvedId;
          }

          if (typeof firstAttachment?._links?.download === "string") {
            const downloadLink = normalizeTargetUrl(
              firstAttachment._links.download,
              cleanBaseUrl
            );
            const byDownloadLink = await tryCandidate(downloadLink);
            if (byDownloadLink) return byDownloadLink;
          }
        }
      } catch {
        // Continue to remaining URL fallbacks
      }
    }

    return null;
  };

  if (preferRest) {
    const restFirst = await tryRestAttachmentDownload();
    if (restFirst) return restFirst;
  }

  // 1. Primary URL
  const primaryHit = await tryCandidate(primaryUrl);
  if (primaryHit) return primaryHit;

  // 2. Official Confluence REST API binary download fallback (bypasses legacy /wiki/download Basic Auth 401/403)
  const restHit = await tryRestAttachmentDownload();
  if (restHit) return restHit;

  // 3. Swap between /thumbnails/ and /attachments/ (e.g., if Confluence failed to generate a thumbnail for SVG/GIF/large PNG)
  if (!isFull && isImage && fullUrl !== primaryUrl) {
    const fullFallback = await tryCandidate(fullUrl);
    if (fullFallback) return fullFallback;
  } else if (isFull && normalizedUrl !== primaryUrl) {
    const thumbFallback = await tryCandidate(normalizedUrl);
    if (thumbFallback) return thumbFallback;
  }

  // 4. Missing /wiki context root recovery for host-relative URLs
  if (
    parsedUrl.hostname.toLowerCase() === baseHost &&
    !parsedUrl.pathname.startsWith("/wiki/")
  ) {
    const withWikiPrefix = `${cleanBaseUrl}/wiki${parsedUrl.pathname}${parsedUrl.search}`;
    const wikiHit = await tryCandidate(withWikiPrefix);
    if (wikiHit) return wikiHit;
  }

  return lastFailure;
}
