import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { getConfluenceFolderLockContext } from "@/lib/confluence-folders";
import { parseSpreadsheetBuffer } from "@/lib/spreadsheet-parser";

export const dynamic = "force-dynamic";

const MAX_SPREADSHEET_BYTES = 25 * 1024 * 1024; // 25 MB binary limit

function safeDecodeURIComponent(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function normalizeConfluenceDownloadUrl(
  rawUrl: string,
  cleanBaseUrl: string,
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) {
    if (
      trimmed.startsWith("/download/") ||
      trimmed.startsWith("/rest/api/")
    ) {
      return `${cleanBaseUrl}/wiki${trimmed}`;
    }
    return `${cleanBaseUrl}${trimmed}`;
  }
  if (
    !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) &&
    (trimmed.startsWith("download/") || trimmed.startsWith("wiki/download/"))
  ) {
    return trimmed.startsWith("wiki/")
      ? `${cleanBaseUrl}/${trimmed}`
      : `${cleanBaseUrl}/wiki/${trimmed}`;
  }
  return trimmed;
}

function isAllowedAtlassianHost(parsedUrl: URL, baseHost: string): boolean {
  const host = parsedUrl.hostname.toLowerCase();
  if (parsedUrl.protocol !== "https:") return false;
  return (
    host === baseHost ||
    host.endsWith(".atlassian.net") ||
    host === "api.atlassian.com" ||
    host === "api.media.atlassian.com" ||
    host === "media-cdn.atlassian.com" ||
    host.endsWith(".media.atlassian.com")
  );
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function isLoginRedirect(url: URL): boolean {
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

async function fetchAttachmentBinary(
  targetUrl: string,
  basicAuthHeader: string,
  baseHost: string,
): Promise<{ ok: boolean; status: number; buffer?: ArrayBuffer }> {
  let currentUrl = targetUrl;
  const MAX_REDIRECTS = 5;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return { ok: false, status: 400 };
    }

    const host = parsed.hostname.toLowerCase();
    const hasPresignedToken =
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("X-Amz-Signature") ||
      parsed.searchParams.has("Signature");

    const headers: Record<string, string> = {
      Accept: "*/*",
    };
    if (
      (host === baseHost || host.endsWith(".atlassian.net")) &&
      !hasPresignedToken
    ) {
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
      if (!location) return { ok: false, status: res.status };
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        return { ok: false, status: 502 };
      }
      if (nextUrl.protocol !== "https:" || isPrivateHost(nextUrl.hostname)) {
        return { ok: false, status: 403 };
      }
      if (isLoginRedirect(nextUrl)) {
        return { ok: false, status: 401 };
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    if (!res.ok) {
      return { ok: false, status: res.status };
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    // Avoid mistaking Confluence login HTML for an actual spreadsheet unless it's explicitly an .xls HTML export
    if (contentType.includes("text/html") && hop > 0) {
      return { ok: false, status: 401 };
    }

    const contentLen = Number(res.headers.get("content-length") || "0");
    if (contentLen > MAX_SPREADSHEET_BYTES) {
      return { ok: false, status: 413 };
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0) {
      return { ok: false, status: 404 };
    }
    if (buffer.byteLength > MAX_SPREADSHEET_BYTES) {
      return { ok: false, status: 413 };
    }

    return { ok: true, status: 200, buffer };
  }

  return { ok: false, status: 502 };
}

async function resolvePageIdByTitle(params: {
  cleanBaseUrl: string;
  basicAuthHeader: string;
  pageTitle: string;
  spaceKey?: string | null;
}): Promise<string | null> {
  const { cleanBaseUrl, basicAuthHeader, pageTitle, spaceKey } = params;
  const qs = new URLSearchParams({
    title: pageTitle.trim(),
    limit: "1",
  });
  if (spaceKey?.trim()) {
    qs.set("spaceKey", spaceKey.trim());
  }

  try {
    const res = await fetch(
      `${cleanBaseUrl}/wiki/rest/api/content?${qs.toString()}`,
      {
        method: "GET",
        headers: {
          Authorization: basicAuthHeader,
          Accept: "application/json",
        },
      },
    );
    if (!res.ok) return null;
    const data = await res.json();
    const first = Array.isArray(data?.results) ? data.results[0] : null;
    return first?.id ? String(first.id) : null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const paramPageId = searchParams.get("pageId")?.trim() || "";
    const paramAttId = searchParams.get("attId")?.trim() || "";
    const paramFilename = searchParams.get("filename")?.trim() || "";
    const paramPageTitle = searchParams.get("pageTitle")?.trim() || "";
    const paramSpaceKey = searchParams.get("spaceKey")?.trim() || "";
    const paramUrl = searchParams.get("url")?.trim() || "";
    const serviceDeskId = searchParams.get("serviceDeskId")?.trim() || null;

    if (!paramPageId && !paramAttId && !paramFilename && !paramUrl) {
      return NextResponse.json(
        { error: "Missing spreadsheet attachment parameters" },
        { status: 400 },
      );
    }

    const session = await auth();
    const rawBaseUrl = session?.siteUrl || process.env.JIRA_BASE_URL || "";
    const { JIRA_USER_EMAIL, JIRA_API_TOKEN } = process.env;

    if (!rawBaseUrl || !JIRA_USER_EMAIL || !JIRA_API_TOKEN) {
      return NextResponse.json(
        { error: "System Account credentials are missing." },
        { status: 501 },
      );
    }

    const cleanBaseUrl = rawBaseUrl
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/wiki$/, "");
    const baseHost = new URL(cleanBaseUrl).hostname.toLowerCase();
    const basicAuthHeader = `Basic ${Buffer.from(
      `${JIRA_USER_EMAIL.trim()}:${JIRA_API_TOKEN.trim()}`,
    ).toString("base64")}`;

    // Enforce Confluence Folder Lock if active
    const folderLock = getConfluenceFolderLockContext(serviceDeskId);
    if (folderLock.isLocked && folderLock.folderIds.length === 0) {
      return NextResponse.json(
        { error: "Access restricted by Confluence folder lock." },
        { status: 403 },
      );
    }

    let effectivePageId = /^\d+$/.test(paramPageId) ? paramPageId : "";
    let effectiveAttId = /^(?:att)?\d+$/.test(paramAttId) ? paramAttId : "";
    let resolvedFilename = paramFilename;

    // Extract pageId/filename from raw URL if needed
    if (paramUrl) {
      const normalized = normalizeConfluenceDownloadUrl(paramUrl, cleanBaseUrl);
      try {
        const parsed = new URL(normalized);
        const m = parsed.pathname.match(
          /\/download\/(?:attachments|thumbnails)\/(\d+)\/([^/?#]+)/i,
        );
        if (m?.[1] && !effectivePageId) effectivePageId = m[1];
        if (m?.[2] && !resolvedFilename) {
          resolvedFilename = safeDecodeURIComponent(m[2]);
        }
      } catch {
        // ignore invalid url
      }
    }

    // If macro pointed to an attachment on another named Confluence page, resolve that page's ID
    if (paramPageTitle) {
      const crossPageId = await resolvePageIdByTitle({
        cleanBaseUrl,
        basicAuthHeader,
        pageTitle: paramPageTitle,
        spaceKey: paramSpaceKey,
      });
      if (crossPageId) {
        effectivePageId = crossPageId;
      }
    }

    let binaryBuffer: ArrayBuffer | undefined;

    // 1. Try direct REST attachment binary download by attachment ID
    if (effectivePageId && effectiveAttId) {
      const attWithPrefix = effectiveAttId.startsWith("att")
        ? effectiveAttId
        : `att${effectiveAttId}`;
      const directRestUrl = `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
        effectivePageId,
      )}/child/attachment/${encodeURIComponent(attWithPrefix)}/download`;
      const hit = await fetchAttachmentBinary(
        directRestUrl,
        basicAuthHeader,
        baseHost,
      );
      if (hit.ok && hit.buffer) {
        binaryBuffer = hit.buffer;
      } else {
        const numericId = effectiveAttId.replace(/^att/, "");
        if (numericId !== attWithPrefix) {
          const hitNumeric = await fetchAttachmentBinary(
            `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
              effectivePageId,
            )}/child/attachment/${encodeURIComponent(numericId)}/download`,
            basicAuthHeader,
            baseHost,
          );
          if (hitNumeric.ok && hitNumeric.buffer) {
            binaryBuffer = hitNumeric.buffer;
          }
        }
      }
    }

    // 2. Lookup attachment by filename on the Confluence page via REST API
    if (!binaryBuffer && effectivePageId && resolvedFilename) {
      const lookupAndDownload = async (
        att: {
          id?: string | number;
          title?: string;
          _links?: { download?: string };
        } | null,
      ) => {
        if (!att) return;
        if (att.title) resolvedFilename = att.title;
        if (att.id) {
          effectiveAttId = String(att.id);
          const byId = await fetchAttachmentBinary(
            `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
              effectivePageId,
            )}/child/attachment/${encodeURIComponent(effectiveAttId)}/download`,
            basicAuthHeader,
            baseHost,
          );
          if (byId.ok && byId.buffer) {
            binaryBuffer = byId.buffer;
            return;
          }
        }
        if (att._links?.download) {
          const dlUrl = normalizeConfluenceDownloadUrl(
            att._links.download,
            cleanBaseUrl,
          );
          const byLink = await fetchAttachmentBinary(
            dlUrl,
            basicAuthHeader,
            baseHost,
          );
          if (byLink.ok && byLink.buffer) {
            binaryBuffer = byLink.buffer;
          }
        }
      };

      try {
        const exactRes = await fetch(
          `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
            effectivePageId,
          )}/child/attachment?filename=${encodeURIComponent(
            resolvedFilename,
          )}&limit=5`,
          {
            method: "GET",
            headers: {
              Authorization: basicAuthHeader,
              Accept: "application/json",
              "X-Atlassian-Token": "no-check",
            },
          },
        );
        if (exactRes.ok) {
          const exactData = await exactRes.json();
          const first = Array.isArray(exactData?.results)
            ? exactData.results[0]
            : null;
          await lookupAndDownload(first);
        }

        // Case-insensitive / decoded fallback across all page attachments
        if (!binaryBuffer) {
          const listRes = await fetch(
            `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
              effectivePageId,
            )}/child/attachment?limit=100`,
            {
              method: "GET",
              headers: {
                Authorization: basicAuthHeader,
                Accept: "application/json",
                "X-Atlassian-Token": "no-check",
              },
            },
          );
          if (listRes.ok) {
            const listData = await listRes.json();
            const targetLower = resolvedFilename.trim().toLowerCase();
            const matched = Array.isArray(listData?.results)
              ? listData.results.find(
                  (item: { title?: string }) =>
                    (item?.title || "").trim().toLowerCase() === targetLower,
                )
              : null;
            await lookupAndDownload(matched);
          }
        }
      } catch {
        // Proceed to URL fallback
      }
    }

    // 3. Direct URL fallback (on allowed Atlassian domain)
    if (!binaryBuffer && paramUrl) {
      const normalized = normalizeConfluenceDownloadUrl(paramUrl, cleanBaseUrl);
      try {
        const parsed = new URL(normalized);
        if (isAllowedAtlassianHost(parsed, baseHost)) {
          const hit = await fetchAttachmentBinary(
            normalized,
            basicAuthHeader,
            baseHost,
          );
          if (hit.ok && hit.buffer) {
            binaryBuffer = hit.buffer;
          }
        }
      } catch {
        // ignore invalid url
      }
    }

    if (!binaryBuffer) {
      return NextResponse.json(
        { error: "Unable to download Excel spreadsheet from Confluence." },
        { status: 404 },
      );
    }

    const finalFilename = resolvedFilename || "Spreadsheet.xlsx";
    const workbook = parseSpreadsheetBuffer(binaryBuffer, finalFilename);

    // Construct authenticated proxy download URL so unlicensed portal users can download the raw .xlsx
    const dlParams = new URLSearchParams();
    const canonicalRestDownload =
      effectivePageId && effectiveAttId
        ? `${cleanBaseUrl}/wiki/rest/api/content/${encodeURIComponent(
            effectivePageId,
          )}/child/attachment/${encodeURIComponent(
            effectiveAttId.startsWith("att")
              ? effectiveAttId
              : `att${effectiveAttId}`,
          )}/download`
        : paramUrl
          ? normalizeConfluenceDownloadUrl(paramUrl, cleanBaseUrl)
          : `${cleanBaseUrl}/wiki/download/attachments/${encodeURIComponent(
              effectivePageId,
            )}/${encodeURIComponent(finalFilename)}`;

    dlParams.set("url", canonicalRestDownload);
    if (effectivePageId) dlParams.set("pageId", effectivePageId);
    if (effectiveAttId) dlParams.set("attId", effectiveAttId);
    dlParams.set("filename", finalFilename);
    dlParams.set("download", "1");
    dlParams.set("fallback", "1");

    const downloadUrl = `/api/jsm/knowledgebase/image?${dlParams.toString()}`;

    return NextResponse.json(
      {
        filename: workbook.filename,
        sheets: workbook.sheets,
        downloadUrl,
      },
      {
        headers: {
          "Cache-Control": "private, max-age=300, stale-while-revalidate=3600",
        },
      },
    );
  } catch (error) {
    console.error("Error parsing Confluence spreadsheet:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to parse spreadsheet attachment",
      },
      { status: 500 },
    );
  }
}
