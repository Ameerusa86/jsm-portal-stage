import { NextResponse } from "next/server";
import { getJiraAuthContext } from "@/lib/jira";

interface IssueAttachmentMeta {
  id?: string | number;
  filename?: string;
  mimeType?: string;
}

export async function GET(
  req: Request,
  {
    params,
  }: { params: Promise<{ id: string; attachmentId: string }> }
) {
  const { id: ticketKey, attachmentId } = await params;

  if (!/^\d+$/.test(attachmentId)) {
    return NextResponse.json(
      { error: "Invalid attachment identifier." },
      { status: 400 }
    );
  }

  const authCtx = await getJiraAuthContext();
  if (!authCtx.isConfigured) {
    return NextResponse.json(
      { error: "Jira credentials are not configured." },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  const isThumb = url.searchParams.get("thumb") === "1";
  const forceDownload = url.searchParams.get("download") === "1";
  const fallbackName = url.searchParams.get("filename") || `attachment-${attachmentId}`;

  try {
    // 1. Verify that this attachmentId actually belongs to the requested ticketKey
    const verifyRes = await fetch(
      `${authCtx.baseUrl}/rest/api/3/issue/${encodeURIComponent(
        ticketKey
      )}?fields=attachment`,
      {
        headers: {
          Authorization: authCtx.authHeader,
          Accept: "application/json",
        },
        cache: "no-store",
      }
    );

    let matchedMeta: IssueAttachmentMeta | undefined;

    if (verifyRes.ok) {
      const issueData = (await verifyRes.json()) as {
        fields?: { attachment?: IssueAttachmentMeta[] };
      };
      const list = issueData.fields?.attachment || [];
      matchedMeta = list.find((a) => String(a.id) === attachmentId);
      if (!matchedMeta) {
        return NextResponse.json(
          { error: "Attachment does not belong to this ticket." },
          { status: 404 }
        );
      }
    } else {
      // Fallback verification via JSM customer request endpoint
      const jsmVerify = await fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodeURIComponent(
          ticketKey
        )}?expand=attachment`,
        {
          headers: {
            Authorization: authCtx.authHeader,
            Accept: "application/json",
          },
          cache: "no-store",
        }
      );
      if (!jsmVerify.ok) {
        return NextResponse.json(
          { error: "Unable to verify ticket attachment access." },
          { status: 403 }
        );
      }
      const jsmJson = (await jsmVerify.json()) as {
        attachments?: {
          values?: Array<{
            filename?: string;
            mimeType?: string;
            _links?: { content?: string; thumbnail?: string };
          }>;
        };
      };
      const jsmFound = (jsmJson.attachments?.values || []).find((item) => {
        const c = item._links?.content || "";
        const t = item._links?.thumbnail || "";
        return c.includes(`/${attachmentId}`) || t.includes(`/${attachmentId}`);
      });
      if (!jsmFound) {
        return NextResponse.json(
          { error: "Attachment does not belong to this ticket." },
          { status: 404 }
        );
      }
      matchedMeta = {
        id: attachmentId,
        filename: jsmFound.filename,
        mimeType: jsmFound.mimeType,
      };
    }

    // 2. Stream attachment thumbnail or content from Jira Cloud
    const encodedAttId = encodeURIComponent(attachmentId);
    let upstreamRes: Response | null = null;

    if (isThumb) {
      const thumbRes = await fetch(
        `${authCtx.baseUrl}/rest/api/3/attachment/thumbnail/${encodedAttId}`,
        {
          headers: { Authorization: authCtx.authHeader },
          cache: "no-store",
        }
      );
      if (thumbRes.ok) {
        upstreamRes = thumbRes;
      }
    }

    if (!upstreamRes) {
      upstreamRes = await fetch(
        `${authCtx.baseUrl}/rest/api/3/attachment/content/${encodedAttId}`,
        {
          headers: { Authorization: authCtx.authHeader },
          cache: "no-store",
        }
      );
    }

    if (!upstreamRes.ok || !upstreamRes.body) {
      return NextResponse.json(
        { error: "Failed to fetch attachment content from Jira." },
        { status: upstreamRes.status || 502 }
      );
    }

    const filename = (matchedMeta?.filename || fallbackName).replace(
      /["\r\n]/g,
      "_"
    );
    const contentType =
      upstreamRes.headers.get("content-type") ||
      matchedMeta?.mimeType ||
      "application/octet-stream";

    // Force download for SVG/HTML or when explicitly requested to prevent active content execution
    const isSafeInlinePreview =
      !forceDownload &&
      (/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(contentType) ||
        contentType.toLowerCase() === "application/pdf");

    const disposition = isSafeInlinePreview
      ? `inline; filename="${filename}"`
      : `attachment; filename="${filename}"`;

    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set("Content-Disposition", disposition);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set(
      "Content-Security-Policy",
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
    );
    headers.set("Cache-Control", "private, max-age=300");

    const contentLength = upstreamRes.headers.get("content-length");
    if (contentLength) {
      headers.set("Content-Length", contentLength);
    }

    return new Response(upstreamRes.body, {
      status: 200,
      headers,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Attachment proxy error";
    console.error("Ticket attachment proxy error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
