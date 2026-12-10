// app/api/jsm/tickets/[id]/comment/route.ts
import { NextResponse } from "next/server";
import { getJiraAuthContext } from "@/lib/jira";
import { TicketAttachment } from "@/types/jsm";

interface PostCommentBody {
  body?: string;
}

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_FILES_PER_REPLY = 5;

function extractAttachmentIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match =
    url.match(/\/attachment\/(?:content|thumbnail)\/(\d+)/) ||
    url.match(/\/secure\/attachment\/(\d+)\//) ||
    url.match(/\/attachment\/(\d+)/);
  return match?.[1] || null;
}

function isImageFile(mimeType = "", filename = ""): boolean {
  return (
    /^image\/(png|jpe?g|gif|webp|svg\+xml|bmp)$/i.test(mimeType) ||
    /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(filename)
  );
}

function toProxyAttachment(
  ticketKey: string,
  att: {
    id: string;
    filename: string;
    mimeType: string;
    size: number;
    created?: string | null;
    authorName?: string;
    authorAvatar?: string;
  }
): TicketAttachment {
  const isImage = isImageFile(att.mimeType, att.filename);
  const base = `/api/jsm/tickets/${encodeURIComponent(
    ticketKey
  )}/attachment/${encodeURIComponent(att.id)}`;

  return {
    id: att.id,
    filename: att.filename,
    mimeType: att.mimeType || "application/octet-stream",
    size: att.size || 0,
    created: att.created || new Date().toISOString(),
    author: att.authorName
      ? { displayName: att.authorName, avatarUrl: att.authorAvatar }
      : undefined,
    url: `${base}?filename=${encodeURIComponent(att.filename)}`,
    thumbnailUrl: isImage ? `${base}?thumb=1` : undefined,
    isImage,
  };
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: ticketKey } = await params;
  const authCtx = await getJiraAuthContext();

  if (!authCtx.isConfigured) {
    return NextResponse.json(
      { error: "Jira credentials are not configured" },
      { status: 401 }
    );
  }

  try {
    const contentType = req.headers.get("content-type") || "";
    let commentBody = "";
    let files: File[] = [];
    let providedServiceDeskId = "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const rawBody = formData.get("body");
      commentBody = typeof rawBody === "string" ? rawBody.trim() : "";
      const rawSdId = formData.get("serviceDeskId");
      providedServiceDeskId = typeof rawSdId === "string" ? rawSdId.trim() : "";

      const rawFiles = formData.getAll("files");
      files = rawFiles.filter(
        (entry): entry is File =>
          typeof entry === "object" &&
          entry !== null &&
          "arrayBuffer" in entry &&
          entry.size > 0
      );
    } else {
      const parsed = (await req.json()) as PostCommentBody;
      commentBody = (parsed.body || "").trim();
    }

    if (!commentBody && files.length === 0) {
      return NextResponse.json(
        { error: "Please enter a reply message or attach at least one file." },
        { status: 400 }
      );
    }

    if (files.length > MAX_FILES_PER_REPLY) {
      return NextResponse.json(
        {
          error: `You can attach up to ${MAX_FILES_PER_REPLY} files per reply.`,
        },
        { status: 400 }
      );
    }

    for (const file of files) {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        return NextResponse.json(
          {
            error: `File "${file.name}" exceeds the 25 MB size limit.`,
          },
          { status: 400 }
        );
      }
    }

    const encodedKey = encodeURIComponent(ticketKey);

    // =========================================================================
    // CASE 1: Plain-text comment without file attachments
    // =========================================================================
    if (files.length === 0) {
      const response = await fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/comment`,
        {
          method: "POST",
          headers: {
            Authorization: authCtx.authHeader,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            body: commentBody,
            public: true,
          }),
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const errorMsg =
          data.errorMessage || data.message || "Failed to post comment to Jira";
        return NextResponse.json(
          { error: errorMsg },
          { status: response.status }
        );
      }

      return NextResponse.json({
        success: true,
        comment: {
          id: String(data.id || Date.now()),
          author: {
            displayName: data.author?.displayName || authCtx.userName || "You",
            emailAddress: data.author?.emailAddress || authCtx.userEmail,
            avatarUrl: data.author?.avatarUrls?.["48x48"],
            isAgent: false,
          },
          body: typeof data.body === "string" ? data.body : commentBody,
          created:
            typeof data.created === "string"
              ? data.created
              : data.created?.iso8601 || new Date().toISOString(),
          isPublic: true,
        },
      });
    }

    // =========================================================================
    // CASE 2: Reply with File / Screenshot Attachments
    // =========================================================================
    let resolvedSdId = providedServiceDeskId;
    if (!resolvedSdId) {
      try {
        const reqInfoRes = await fetch(
          `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}`,
          {
            headers: {
              Authorization: authCtx.authHeader,
              Accept: "application/json",
            },
            cache: "no-store",
          }
        );
        if (reqInfoRes.ok) {
          const reqInfo = (await reqInfoRes.json()) as {
            serviceDeskId?: string | number;
          };
          if (reqInfo.serviceDeskId) {
            resolvedSdId = String(reqInfo.serviceDeskId);
          }
        }
      } catch {
        // Fall back to authCtx.serviceDeskId
      }
    }
    if (!resolvedSdId && authCtx.serviceDeskId) {
      resolvedSdId = authCtx.serviceDeskId;
    }

    const uploadedAttachments: TicketAttachment[] = [];

    // ATTEMPT A: Native JSM Temporary File -> Customer Request Attachment + Comment
    if (resolvedSdId) {
      try {
        const tempIds: string[] = [];

        for (const file of files) {
          const tempForm = new FormData();
          tempForm.append("file", file, file.name);

          const tempRes = await fetch(
            `${authCtx.baseUrl}/rest/servicedeskapi/servicedesk/${encodeURIComponent(
              resolvedSdId
            )}/attachTemporaryFile`,
            {
              method: "POST",
              headers: {
                Authorization: authCtx.authHeader,
                Accept: "application/json",
                "X-Atlassian-Token": "no-check",
                "X-ExperimentalApi": "opt-in",
              },
              body: tempForm,
            }
          );

          if (!tempRes.ok) {
            tempIds.length = 0;
            break;
          }

          const tempJson = (await tempRes.json()) as {
            temporaryAttachments?: Array<{ temporaryAttachmentId?: string }>;
          };
          for (const item of tempJson.temporaryAttachments || []) {
            if (item.temporaryAttachmentId) {
              tempIds.push(item.temporaryAttachmentId);
            }
          }
        }

        if (tempIds.length === files.length && tempIds.length > 0) {
          const attachPayload: Record<string, unknown> = {
            temporaryAttachmentIds: tempIds,
            public: true,
          };
          if (commentBody) {
            attachPayload.additionalComment = { body: commentBody };
          }

          const attachRes = await fetch(
            `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/attachment`,
            {
              method: "POST",
              headers: {
                Authorization: authCtx.authHeader,
                "Content-Type": "application/json",
                Accept: "application/json",
                "X-ExperimentalApi": "opt-in",
              },
              body: JSON.stringify(attachPayload),
            }
          );

          if (attachRes.ok) {
            const attachData = (await attachRes.json()) as {
              comment?: {
                id?: string | number;
                body?: string;
                created?: { iso8601?: string } | string;
                author?: {
                  displayName?: string;
                  emailAddress?: string;
                  avatarUrls?: Record<string, string>;
                };
              };
              attachments?: {
                values?: Array<{
                  filename?: string;
                  mimeType?: string;
                  size?: number;
                  created?: { iso8601?: string } | string;
                  author?: {
                    displayName?: string;
                    avatarUrls?: Record<string, string>;
                  };
                  _links?: { content?: string; thumbnail?: string };
                }>;
              };
            };

            for (const rawAtt of attachData.attachments?.values || []) {
              const attId =
                extractAttachmentIdFromUrl(rawAtt._links?.content) ||
                extractAttachmentIdFromUrl(rawAtt._links?.thumbnail);
              if (attId && rawAtt.filename) {
                const createdIso =
                  typeof rawAtt.created === "string"
                    ? rawAtt.created
                    : rawAtt.created?.iso8601 || new Date().toISOString();
                uploadedAttachments.push(
                  toProxyAttachment(ticketKey, {
                    id: attId,
                    filename: rawAtt.filename,
                    mimeType: rawAtt.mimeType || "application/octet-stream",
                    size: rawAtt.size || 0,
                    created: createdIso,
                    authorName:
                      rawAtt.author?.displayName || authCtx.userName || "You",
                    authorAvatar: rawAtt.author?.avatarUrls?.["48x48"],
                  })
                );
              }
            }

            const c = attachData.comment;
            const effectiveBody =
              (typeof c?.body === "string" ? c.body : commentBody) ||
              `Attached ${files.map((f) => f.name).join(", ")}`;

            return NextResponse.json({
              success: true,
              attachments: uploadedAttachments,
              comment: {
                id: String(c?.id || Date.now()),
                author: {
                  displayName:
                    c?.author?.displayName || authCtx.userName || "You",
                  emailAddress: c?.author?.emailAddress || authCtx.userEmail,
                  avatarUrl: c?.author?.avatarUrls?.["48x48"],
                  isAgent: false,
                },
                body: effectiveBody,
                created:
                  typeof c?.created === "string"
                    ? c.created
                    : c?.created?.iso8601 || new Date().toISOString(),
                isPublic: true,
                attachments:
                  uploadedAttachments.length > 0
                    ? uploadedAttachments
                    : undefined,
              },
            });
          }
        }
      } catch (jsmAttachErr) {
        console.warn(
          "JSM temporary attachment flow failed, trying Jira Core fallback:",
          jsmAttachErr
        );
      }
    }

    // ATTEMPT B: Fallback to Jira Core /rest/api/3/issue/{key}/attachments + public comment
    const coreForm = new FormData();
    for (const file of files) {
      coreForm.append("file", file, file.name);
    }

    const coreAttachRes = await fetch(
      `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}/attachments`,
      {
        method: "POST",
        headers: {
          Authorization: authCtx.authHeader,
          Accept: "application/json",
          "X-Atlassian-Token": "no-check",
        },
        body: coreForm,
      }
    );

    if (!coreAttachRes.ok) {
      const errText = await coreAttachRes.text().catch(() => "");
      return NextResponse.json(
        {
          error:
            errText && errText.length < 180
              ? errText
              : "Failed to upload attachment(s) to Jira.",
        },
        { status: coreAttachRes.status || 400 }
      );
    }

    const coreCreated = (await coreAttachRes.json()) as Array<{
      id?: string | number;
      filename?: string;
      mimeType?: string;
      size?: number;
      created?: string;
      author?: {
        displayName?: string;
        avatarUrls?: Record<string, string>;
      };
    }>;

    for (const item of Array.isArray(coreCreated) ? coreCreated : []) {
      if (!item.id || !item.filename) continue;
      uploadedAttachments.push(
        toProxyAttachment(ticketKey, {
          id: String(item.id),
          filename: item.filename,
          mimeType: item.mimeType || "application/octet-stream",
          size: item.size || 0,
          created: item.created || new Date().toISOString(),
          authorName: item.author?.displayName || authCtx.userName || "You",
          authorAvatar: item.author?.avatarUrls?.["48x48"],
        })
      );
    }

    const fallbackCommentText =
      commentBody || `Attached: ${files.map((f) => f.name).join(", ")}`;

    const commentRes = await fetch(
      `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/comment`,
      {
        method: "POST",
        headers: {
          Authorization: authCtx.authHeader,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          body: fallbackCommentText,
          public: true,
        }),
      }
    );

    const commentData = await commentRes.json().catch(() => ({}));

    return NextResponse.json({
      success: true,
      attachments: uploadedAttachments,
      comment: {
        id: String(commentData.id || Date.now()),
        author: {
          displayName:
            commentData.author?.displayName || authCtx.userName || "You",
          emailAddress:
            commentData.author?.emailAddress || authCtx.userEmail,
          avatarUrl: commentData.author?.avatarUrls?.["48x48"],
          isAgent: false,
        },
        body: fallbackCommentText,
        created:
          typeof commentData.created === "string"
            ? commentData.created
            : commentData.created?.iso8601 || new Date().toISOString(),
        isPublic: true,
        attachments:
          uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
      },
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to post comment";
    console.error("Comment submission error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
