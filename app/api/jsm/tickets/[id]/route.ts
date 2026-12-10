// app/api/jsm/tickets/[id]/route.ts
import { NextResponse } from "next/server";
import { getJiraAuthContext } from "@/lib/jira";
import {
  TicketAttachment,
  TicketCommentItem,
  TicketDetail,
  TicketFieldValue,
  TicketParticipant,
  TicketStatusItem,
} from "@/types/jsm";

interface JsmAttachmentRaw {
  filename?: string;
  author?: {
    displayName?: string;
    avatarUrls?: Record<string, string>;
  };
  created?: { iso8601?: string } | string;
  size?: number;
  mimeType?: string;
  _links?: {
    content?: string;
    thumbnail?: string;
  };
}

interface JsmRequestFieldRaw {
  fieldId?: string;
  label?: string;
  value?: unknown;
  renderedValue?: {
    html?: string;
  };
}

interface JsmParticipantRaw {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
  avatarUrls?: Record<string, string>;
}

interface JsmRequestResponse {
  issueId?: string;
  issueKey?: string;
  serviceDeskId?: string | number;
  requestTypeId?: string | number;
  requestType?: {
    id?: string | number;
    name?: string;
    description?: string;
    icon?: {
      _links?: {
        iconUrls?: Record<string, string>;
      };
    };
  };
  createdDate?: { iso8601?: string; friendly?: string };
  currentStatus?: {
    status?: string;
    statusCategory?: string;
    statusDate?: { iso8601?: string; friendly?: string };
  };
  reporter?: {
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  requestFieldValues?: JsmRequestFieldRaw[];
  participants?: {
    values?: JsmParticipantRaw[];
  };
  attachments?: {
    values?: JsmAttachmentRaw[];
  };
  _links?: {
    web?: string;
  };
}

interface JsmStatusResponse {
  values?: Array<{
    status?: string;
    statusCategory?: string;
    statusDate?: { iso8601?: string; friendly?: string };
  }>;
}

interface JsmCommentItem {
  id?: string;
  body?: string;
  created?: { iso8601?: string; friendly?: string } | string;
  author?: {
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  public?: boolean;
  attachments?: {
    values?: JsmAttachmentRaw[];
  };
}

interface JsmCommentsResponse {
  values?: JsmCommentItem[];
}

interface JiraAttachmentRaw {
  id?: string | number;
  filename?: string;
  mimeType?: string;
  size?: number;
  created?: string;
  author?: {
    displayName?: string;
    avatarUrls?: Record<string, string>;
  };
}

interface JiraIssueFields {
  summary?: string;
  description?: unknown;
  created?: string;
  updated?: string;
  status?: {
    name?: string;
    statusCategory?: {
      key?: string;
      name?: string;
    };
  };
  issuetype?: {
    name?: string;
    iconUrl?: string;
  };
  customfield_10010?: {
    requestType?: {
      name?: string;
      icon?: {
        _links?: {
          iconUrls?: Record<string, string>;
        };
      };
    };
  };
  customfield_10002?: JsmParticipantRaw[];
  priority?: { name?: string; iconUrl?: string };
  reporter?: {
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  assignee?: {
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  project?: { name?: string; key?: string };
  organizations?: Array<{ id?: string; name?: string }>;
  resolution?: { name?: string; date?: string };
  attachment?: JiraAttachmentRaw[];
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function adfToPlainText(node: unknown): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node !== "object") return String(node);

  const obj = node as {
    type?: string;
    text?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
  };

  if (obj.type === "text") {
    return obj.text || "";
  }
  if (obj.type === "hardBreak") {
    return "\n";
  }
  if (obj.type === "mention") {
    return String(obj.attrs?.text || "@user");
  }
  if (obj.type === "inlineCard" || obj.type === "blockCard") {
    return String(obj.attrs?.url || "");
  }

  const children = Array.isArray(obj.content) ? obj.content : [];

  if (obj.type === "bulletList") {
    return (
      children
        .map((item) => `• ${adfToPlainText(item).trim()}`)
        .filter((line) => line !== "•")
        .join("\n") + "\n\n"
    );
  }

  if (obj.type === "orderedList") {
    return (
      children
        .map((item, idx) => `${idx + 1}. ${adfToPlainText(item).trim()}`)
        .join("\n") + "\n\n"
    );
  }

  if (obj.type === "listItem") {
    return children.map(adfToPlainText).join("").trim();
  }

  if (obj.type === "codeBlock") {
    const code = children.map(adfToPlainText).join("");
    return code ? `${code}\n\n` : "";
  }

  if (obj.type === "tableRow") {
    return (
      children
        .map((cell) => adfToPlainText(cell).replace(/\n+/g, " ").trim())
        .join(" | ") + "\n"
    );
  }

  if (
    obj.type === "paragraph" ||
    obj.type === "heading" ||
    obj.type === "blockquote" ||
    obj.type === "panel"
  ) {
    const inner = children.map(adfToPlainText).join("").trim();
    return inner ? `${inner}\n\n` : "";
  }

  return children
    .map(adfToPlainText)
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatRequestFieldValue(
  value: unknown,
  renderedHtml?: string
): string {
  if (value === null || value === undefined) {
    return renderedHtml ? stripHtmlToText(renderedHtml) : "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => formatRequestFieldValue(item))
      .filter(Boolean);
    return parts.join(", ");
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (rec.type === "doc") {
      return adfToPlainText(rec);
    }
    if ("child" in rec && rec.child && typeof rec.child === "object") {
      const parentStr = String(
        rec.value || rec.label || rec.name || ""
      ).trim();
      const childStr = formatRequestFieldValue(rec.child);
      return [parentStr, childStr].filter(Boolean).join(" → ");
    }
    for (const key of [
      "displayName",
      "label",
      "value",
      "name",
      "emailAddress",
      "key",
      "text",
      "friendly",
      "iso8601",
    ]) {
      if (typeof rec[key] === "string" && (rec[key] as string).trim()) {
        return (rec[key] as string).trim();
      }
    }
  }
  if (renderedHtml) {
    return stripHtmlToText(renderedHtml);
  }
  return "";
}

function extractAttachmentIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match =
    url.match(/\/attachment\/(?:content|thumbnail)\/(\d+)/) ||
    url.match(/\/secure\/attachment\/(\d+)\//) ||
    url.match(/\/attachment\/(\d+)/);
  return match?.[1] || null;
}

function isImageAttachment(mimeType = "", filename = ""): boolean {
  return (
    /^image\/(png|jpe?g|gif|webp|svg\+xml|bmp)$/i.test(mimeType) ||
    /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(filename)
  );
}

function buildProxyAttachment(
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
  const isImage = isImageAttachment(att.mimeType, att.filename);
  const base = `/api/jsm/tickets/${encodeURIComponent(
    ticketKey
  )}/attachment/${encodeURIComponent(att.id)}`;

  return {
    id: att.id,
    filename: att.filename,
    mimeType: att.mimeType || "application/octet-stream",
    size: att.size || 0,
    created: att.created || null,
    author: att.authorName
      ? {
          displayName: att.authorName,
          avatarUrl: att.authorAvatar,
        }
      : undefined,
    url: `${base}?filename=${encodeURIComponent(att.filename)}`,
    thumbnailUrl: isImage ? `${base}?thumb=1` : undefined,
    isImage,
  };
}

function extractProformaFields(
  propValue: unknown,
  existingLabels: Set<string>
): TicketFieldValue[] {
  if (!propValue || typeof propValue !== "object") return [];
  const results: TicketFieldValue[] = [];

  const root = propValue as {
    forms?: Array<{
      design?: {
        questions?: Record<
          string,
          {
            label?: string;
            choices?: Array<{ id?: string | number; label?: string }>;
          }
        >;
      };
      state?: {
        answers?: Record<
          string,
          {
            text?: string;
            date?: string;
            time?: string;
            number?: number;
            choices?: Array<string | number>;
            users?: Array<string | { displayName?: string }>;
          }
        >;
      };
    }>;
  };

  const forms = Array.isArray(root.forms) ? root.forms : [];
  for (const form of forms) {
    const questions = form.design?.questions || {};
    const answers = form.state?.answers || {};

    for (const [qId, ans] of Object.entries(answers)) {
      const q = questions[qId];
      const label = (q?.label || `Question ${qId}`).trim();
      if (existingLabels.has(label.toLowerCase())) continue;

      let formatted = "";
      if (ans.text && ans.text.trim()) {
        formatted = ans.text.trim();
      } else if (Array.isArray(ans.choices) && ans.choices.length > 0) {
        const choiceMap = new Map<string, string>();
        (q?.choices || []).forEach((c) => {
          if (c.id !== undefined && c.label) {
            choiceMap.set(String(c.id), c.label);
          }
        });
        formatted = ans.choices
          .map((cId) => choiceMap.get(String(cId)) || String(cId))
          .join(", ");
      } else if (ans.date) {
        formatted = ans.time ? `${ans.date} ${ans.time}` : ans.date;
      } else if (ans.time) {
        formatted = ans.time;
      } else if (typeof ans.number === "number") {
        formatted = String(ans.number);
      } else if (Array.isArray(ans.users) && ans.users.length > 0) {
        formatted = ans.users
          .map((u) => (typeof u === "string" ? u : u.displayName || ""))
          .filter(Boolean)
          .join(", ");
      }

      if (formatted) {
        existingLabels.add(label.toLowerCase());
        results.push({
          fieldId: `proforma-${qId}`,
          label,
          value: formatted,
        });
      }
    }
  }

  return results;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: ticketKey } = await params;
  const authCtx = await getJiraAuthContext();

  if (!authCtx.isConfigured) {
    return NextResponse.json(
      { error: "Jira credentials are not configured." },
      { status: 401 }
    );
  }

  const commonHeaders = {
    Authorization: authCtx.authHeader,
    Accept: "application/json",
  };

  try {
    const encodedKey = encodeURIComponent(ticketKey);

    // Fetch JSM request details, Jira issue fields, status history, comments, and ProForma answers in parallel
    const [
      requestSettled,
      issueSettled,
      statusSettled,
      commentsSettled,
      proformaSettled,
    ] = await Promise.allSettled([
      fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}?expand=requestFieldValues,participant,attachment,requestType`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}?fields=summary,description,issuetype,created,updated,status,reporter,priority,assignee,project,attachment,organizations,resolution,customfield_10010,customfield_10002`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/status`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/comment?public=true&expand=attachment`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}/properties/proforma.forms.i1`,
        { headers: commonHeaders, cache: "no-store" }
      ),
    ]);

    let jsmData: JsmRequestResponse | null = null;
    if (requestSettled.status === "fulfilled" && requestSettled.value.ok) {
      jsmData = (await requestSettled.value.json()) as JsmRequestResponse;
    }

    let issueFields: JiraIssueFields = {};
    let issueIdFromCore: string | undefined;
    if (issueSettled.status === "fulfilled" && issueSettled.value.ok) {
      const issueData = (await issueSettled.value.json()) as {
        id?: string;
        fields?: JiraIssueFields;
      };
      issueIdFromCore = issueData.id;
      if (issueData.fields) {
        issueFields = issueData.fields;
      }
    }

    if (!jsmData && !issueIdFromCore) {
      return NextResponse.json(
        { error: `Ticket ${ticketKey} could not be found.` },
        { status: 404 }
      );
    }

    // Resolve Summary
    let summary = issueFields.summary || "";
    if (!summary && Array.isArray(jsmData?.requestFieldValues)) {
      const summaryField = jsmData.requestFieldValues.find(
        (f) => f.fieldId === "summary"
      );
      if (summaryField) {
        summary = formatRequestFieldValue(
          summaryField.value,
          summaryField.renderedValue?.html
        );
      }
    }
    if (!summary) {
      summary = `Request ${ticketKey}`;
    }

    // Resolve Original Description & Submitted Form Fields
    let description = "";
    const requestFields: TicketFieldValue[] = [];
    const seenFieldLabels = new Set<string>();

    if (Array.isArray(jsmData?.requestFieldValues)) {
      for (const rf of jsmData.requestFieldValues) {
        const fid = (rf.fieldId || "").trim();
        if (fid === "summary" || fid === "attachment") continue;

        const formatted = formatRequestFieldValue(
          rf.value,
          rf.renderedValue?.html
        );
        if (!formatted) continue;

        if (fid === "description") {
          description = formatted;
          continue;
        }

        const label = (rf.label || fid || "Field").trim();
        seenFieldLabels.add(label.toLowerCase());
        requestFields.push({
          fieldId: fid || label,
          label,
          value: formatted,
        });
      }
    }

    if (!description && issueFields.description) {
      description = adfToPlainText(issueFields.description);
    }

    // Append ProForma form answers if present on the issue
    if (proformaSettled.status === "fulfilled" && proformaSettled.value.ok) {
      try {
        const propJson = (await proformaSettled.value.json()) as {
          value?: unknown;
        };
        const proformaItems = extractProformaFields(
          propJson.value,
          seenFieldLabels
        );
        requestFields.push(...proformaItems);
      } catch {
        // Ignore optional ProForma parse errors
      }
    }

    // Build Attachments Map & Array
    const attachmentById = new Map<string, TicketAttachment>();
    const attachmentByFilename = new Map<string, TicketAttachment>();

    if (Array.isArray(issueFields.attachment)) {
      for (const att of issueFields.attachment) {
        if (!att.id || !att.filename) continue;
        const mapped = buildProxyAttachment(ticketKey, {
          id: String(att.id),
          filename: att.filename,
          mimeType: att.mimeType || "application/octet-stream",
          size: att.size || 0,
          created: att.created || null,
          authorName: att.author?.displayName,
          authorAvatar: att.author?.avatarUrls?.["48x48"],
        });
        attachmentById.set(mapped.id, mapped);
        attachmentByFilename.set(mapped.filename, mapped);
      }
    }

    if (Array.isArray(jsmData?.attachments?.values)) {
      for (const att of jsmData.attachments.values) {
        const extractedId =
          extractAttachmentIdFromUrl(att._links?.content) ||
          extractAttachmentIdFromUrl(att._links?.thumbnail);
        if (!extractedId || !att.filename) continue;
        if (attachmentById.has(extractedId)) continue;

        const createdIso =
          typeof att.created === "string"
            ? att.created
            : att.created?.iso8601 || null;

        const mapped = buildProxyAttachment(ticketKey, {
          id: extractedId,
          filename: att.filename,
          mimeType: att.mimeType || "application/octet-stream",
          size: att.size || 0,
          created: createdIso,
          authorName: att.author?.displayName,
          authorAvatar: att.author?.avatarUrls?.["48x48"],
        });
        attachmentById.set(mapped.id, mapped);
        attachmentByFilename.set(mapped.filename, mapped);
      }
    }

    // Build Request Participants (CC'd colleagues)
    const participantsMap = new Map<string, TicketParticipant>();
    const addRawParticipant = (p?: JsmParticipantRaw) => {
      if (!p) return;
      const key = (
        p.accountId ||
        p.emailAddress ||
        p.displayName ||
        ""
      )
        .toLowerCase()
        .trim();
      if (!key || participantsMap.has(key)) return;
      participantsMap.set(key, {
        accountId: p.accountId,
        displayName: p.displayName || p.emailAddress || "Participant",
        emailAddress: p.emailAddress,
        avatarUrl:
          p.avatarUrls?.["48x48"] ||
          p.avatarUrls?.["32x32"] ||
          undefined,
      });
    };

    (jsmData?.participants?.values || []).forEach(addRawParticipant);
    (issueFields.customfield_10002 || []).forEach(addRawParticipant);
    const participants = Array.from(participantsMap.values());

    // Status History
    let statusHistory: TicketStatusItem[] = [];
    if (statusSettled.status === "fulfilled" && statusSettled.value.ok) {
      const statusData = (await statusSettled.value.json()) as JsmStatusResponse;
      statusHistory = (statusData.values || []).map((s) => ({
        status: s.status || "Unknown",
        statusCategory: s.statusCategory,
        statusDate: s.statusDate?.iso8601 || null,
      }));
    }

    if (statusHistory.length === 0 && jsmData?.currentStatus?.status) {
      statusHistory.push({
        status: jsmData.currentStatus.status,
        statusCategory: jsmData.currentStatus.statusCategory,
        statusDate: jsmData.currentStatus.statusDate?.iso8601 || null,
      });
    }

    // Public Comments (including per-comment attachments)
    let comments: TicketCommentItem[] = [];
    if (commentsSettled.status === "fulfilled" && commentsSettled.value.ok) {
      const commentsData =
        (await commentsSettled.value.json()) as JsmCommentsResponse;
      comments = (commentsData.values || []).map((c) => {
        const authorEmail = c.author?.emailAddress || "";
        const isCurrentUser =
          authCtx.userEmail &&
          authorEmail.toLowerCase() === authCtx.userEmail.toLowerCase();

        const commentAttachments: TicketAttachment[] = [];
        for (const rawAtt of c.attachments?.values || []) {
          const attId =
            extractAttachmentIdFromUrl(rawAtt._links?.content) ||
            extractAttachmentIdFromUrl(rawAtt._links?.thumbnail);
          if (attId && attachmentById.has(attId)) {
            commentAttachments.push(attachmentById.get(attId)!);
          } else if (attId && rawAtt.filename) {
            const createdIso =
              typeof rawAtt.created === "string"
                ? rawAtt.created
                : rawAtt.created?.iso8601 || null;
            const mapped = buildProxyAttachment(ticketKey, {
              id: attId,
              filename: rawAtt.filename,
              mimeType: rawAtt.mimeType || "application/octet-stream",
              size: rawAtt.size || 0,
              created: createdIso,
              authorName: rawAtt.author?.displayName,
              authorAvatar: rawAtt.author?.avatarUrls?.["48x48"],
            });
            attachmentById.set(attId, mapped);
            commentAttachments.push(mapped);
          } else if (
            rawAtt.filename &&
            attachmentByFilename.has(rawAtt.filename)
          ) {
            commentAttachments.push(
              attachmentByFilename.get(rawAtt.filename)!
            );
          }
        }

        return {
          id: String(c.id || Math.random()),
          author: {
            displayName: c.author?.displayName || "Support Specialist",
            emailAddress: c.author?.emailAddress,
            avatarUrl: c.author?.avatarUrls?.["48x48"],
            isAgent: !isCurrentUser,
          },
          body: typeof c.body === "string" ? c.body : JSON.stringify(c.body),
          created:
            typeof c.created === "string"
              ? c.created
              : c.created?.iso8601 || new Date().toISOString(),
          isPublic: c.public ?? true,
          attachments:
            commentAttachments.length > 0 ? commentAttachments : undefined,
        };
      });
    }

    // Resolve accurate Request Type (never hardcode "Service Request" when metadata exists)
    const jsmCustomRt = issueFields.customfield_10010?.requestType;
    const resolvedTypeName =
      jsmData?.requestType?.name ||
      jsmCustomRt?.name ||
      issueFields.issuetype?.name ||
      "Service Request";

    const resolvedTypeIcon =
      jsmData?.requestType?.icon?._links?.iconUrls?.["48x48"] ||
      jsmData?.requestType?.icon?._links?.iconUrls?.["24x24"] ||
      jsmCustomRt?.icon?._links?.iconUrls?.["48x48"] ||
      issueFields.issuetype?.iconUrl;

    // Resolve genuine JSM Client / Organization without falling back to project name
    const orgNames = (issueFields.organizations || [])
      .map((org) => org.name?.trim())
      .filter((name): name is string => Boolean(name));
    const clientName = orgNames.length > 0 ? orgNames.join(", ") : null;

    const hostUrl =
      authCtx.siteUrl ||
      process.env.JIRA_BASE_URL?.replace(/\/+$/, "") ||
      "https://emsmc1.atlassian.net";

    const detail: TicketDetail = {
      id: jsmData?.issueId || issueIdFromCore || ticketKey,
      key: ticketKey,
      summary,
      description: description || null,
      status:
        jsmData?.currentStatus?.status ||
        issueFields.status?.name ||
        "In Progress",
      statusCategory:
        jsmData?.currentStatus?.statusCategory ||
        issueFields.status?.statusCategory?.key ||
        "INDETERMINATE",
      type: resolvedTypeName,
      typeIconUrl: resolvedTypeIcon,
      clientName,
      organization: clientName,
      created:
        jsmData?.createdDate?.iso8601 || issueFields.created || null,
      updated:
        issueFields.updated ||
        jsmData?.currentStatus?.statusDate?.iso8601 ||
        null,
      priority: issueFields.priority?.name
        ? {
            name: issueFields.priority.name,
            iconUrl: issueFields.priority.iconUrl,
          }
        : undefined,
      projectName: issueFields.project?.name,
      projectKey: issueFields.project?.key,
      resolution: issueFields.resolution
        ? {
            name: issueFields.resolution.name,
            date: issueFields.resolution.date,
          }
        : undefined,
      reporter: {
        displayName:
          jsmData?.reporter?.displayName || issueFields.reporter?.displayName,
        emailAddress:
          jsmData?.reporter?.emailAddress || issueFields.reporter?.emailAddress,
        avatarUrl:
          jsmData?.reporter?.avatarUrls?.["48x48"] ||
          issueFields.reporter?.avatarUrls?.["48x48"],
      },
      assignee: issueFields.assignee?.displayName
        ? {
            displayName: issueFields.assignee.displayName,
            emailAddress: issueFields.assignee.emailAddress,
            avatarUrl: issueFields.assignee.avatarUrls?.["48x48"],
          }
        : undefined,
      requestFields,
      attachments: Array.from(attachmentById.values()),
      participants,
      statusHistory,
      comments,
      serviceDeskId: jsmData?.serviceDeskId
        ? String(jsmData.serviceDeskId)
        : undefined,
      portalUrl:
        jsmData?._links?.web ||
        `${hostUrl}/servicedesk/customer/user/requests?issueKey=${encodedKey}`,
      backendUrl: `${hostUrl}/browse/${encodedKey}`,
    };

    return NextResponse.json(detail);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error("Ticket details API error:", error);
    return NextResponse.json(
      { error: "Failed to load ticket details", details: message },
      { status: 500 }
    );
  }
}
