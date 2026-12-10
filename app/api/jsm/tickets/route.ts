import { NextResponse } from "next/server";
import { getJiraAuthContext } from "@/lib/jira";
import { PaginatedTicketsResponse, TicketItem } from "@/types/jsm";

interface JiraSearchResponse {
  issues?: Array<{
    id: string;
    key: string;
    fields: {
      summary?: string;
      created?: string;
      updated?: string;
      status?: {
        name?: string;
        statusCategory?: {
          id?: number;
          key?: string;
          name?: string;
          colorName?: string;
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
      project?: {
        id?: string;
        name?: string;
        key?: string;
      };
      priority?: {
        name?: string;
        iconUrl?: string;
      };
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
      organizations?: Array<{
        id?: string;
        name?: string;
      }>;
      resolution?: {
        name?: string;
        date?: string;
      };
    };
  }>;
  nextPageToken?: string;
  isLast?: boolean;
  startAt?: number;
  maxResults?: number;
  total?: number;
}

function resolveStatusCategory(
  catKey?: string,
  statusName?: string
): "new" | "indeterminate" | "done" {
  if (catKey === "new" || catKey === "indeterminate" || catKey === "done") {
    return catKey;
  }
  const s = (statusName || "").toLowerCase();
  if (
    s.includes("done") ||
    s.includes("resolved") ||
    s.includes("closed") ||
    s.includes("completed") ||
    s.includes("cancel")
  ) {
    return "done";
  }
  if (
    s.includes("open") ||
    s.includes("new") ||
    s.includes("to do") ||
    s.includes("submitted") ||
    s.includes("waiting for support")
  ) {
    return "new";
  }
  return "indeterminate";
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const searchParam = searchParams.get("search") || searchParams.get("q") || "";
  const spaceParam = searchParams.get("space") || searchParams.get("project") || "";
  const columnParam = searchParams.get("column") || "";
  const valueParam = searchParams.get("value") || "";
  const rawLimit = parseInt(searchParams.get("limit") || "100", 10);
  const limitParam = Number.isFinite(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), 100)
    : 100;
  const nextPageTokenParam = searchParams.get("nextPageToken")?.trim() || "";
  const rawStartAt = parseInt(searchParams.get("startAt") || "0", 10);
  const startAtParam = Number.isFinite(rawStartAt) && rawStartAt > 0 ? rawStartAt : 0;
  const paginateMode =
    searchParams.get("paginate") === "true" ||
    searchParams.get("paginate") === "1";

  const authCtx = await getJiraAuthContext();

  if (!authCtx.isConfigured) {
    return NextResponse.json(
      { error: "Jira credentials are not configured" },
      { status: 401 },
    );
  }

  // Construct dynamic JQL query for Jira Cloud
  const jqlClauses: string[] = [];

  if (authCtx.authType === "oauth") {
    jqlClauses.push("reporter = currentUser()");
  } else if (authCtx.userEmail) {
    const cleanEmail = authCtx.userEmail.replace(/"/g, '\\"');
    const resolvedAccountIds = new Set<string>();

    // Resolve Jira/JSM customer accountId(s) for the logged-in user's email
    try {
      const userSearchRes = await fetch(
        `${authCtx.baseUrl}/rest/api/3/user/search?query=${encodeURIComponent(
          authCtx.userEmail
        )}&maxResults=10`,
        {
          headers: {
            Authorization: authCtx.authHeader,
            Accept: "application/json",
          },
          cache: "no-store",
        }
      );
      if (userSearchRes.ok) {
        const users = (await userSearchRes.json()) as Array<{
          accountId?: string;
          emailAddress?: string;
        }>;
        if (Array.isArray(users)) {
          users.forEach((u) => {
            if (u.accountId) {
              resolvedAccountIds.add(u.accountId);
            }
          });
        }
      }
    } catch {
      // Ignore user lookup error and fall back to email/accountId
    }

    if (resolvedAccountIds.size > 0) {
      const idList = Array.from(resolvedAccountIds)
        .map((id) => `"${id.replace(/"/g, '\\"')}"`)
        .join(", ");
      jqlClauses.push(
        `(reporter in (${idList}) OR description ~ "${cleanEmail}")`
      );
    } else {
      // User may already exist by email or via description tag if not yet indexed in Jira user search
      jqlClauses.push(`reporter = "${cleanEmail}"`);
    }
  }

  if (spaceParam && spaceParam !== "all") {
    jqlClauses.push(`project = "${spaceParam.replace(/"/g, '\\"')}"`);
  }

  if (searchParam) {
    jqlClauses.push(`(text ~ "${searchParam.replace(/"/g, '\\"')}*" OR key = "${searchParam.replace(/"/g, '\\"')}")`);
  }

  if (columnParam && valueParam) {
    const col = columnParam.toLowerCase();
    const cleanVal = valueParam.replace(/"/g, '\\"');
    if (col === "assignee") {
      jqlClauses.push(`assignee ~ "${cleanVal}"`);
    } else if (col === "priority") {
      jqlClauses.push(`priority = "${cleanVal}"`);
    } else if (col === "status") {
      jqlClauses.push(`status = "${cleanVal}"`);
    } else if (col === "type") {
      jqlClauses.push(`issuetype = "${cleanVal}"`);
    } else if (col === "key") {
      jqlClauses.push(`key = "${cleanVal}"`);
    } else if (col === "client" || col === "organization") {
      // Jira Service Management Organization JQL
      jqlClauses.push(`organizations = "${cleanVal}"`);
    }
  }

  const jql = jqlClauses.length > 0
    ? `${jqlClauses.join(" AND ")} ORDER BY created DESC`
    : `ORDER BY created DESC`;

  const fields =
    "summary,created,updated,status,issuetype,project,priority,reporter,assignee,resolution,organizations,customfield_10010";

  const emptyResponse = () =>
    paginateMode
      ? NextResponse.json<PaginatedTicketsResponse>({
          tickets: [],
          nextPageToken: null,
          nextStartAt: null,
          hasMore: false,
        })
      : NextResponse.json([]);

  try {
    const tokenQs = nextPageTokenParam
      ? `&nextPageToken=${encodeURIComponent(nextPageTokenParam)}`
      : "";

    const response = await fetch(
      `${authCtx.baseUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(
        jql
      )}&maxResults=${limitParam}&fields=${fields}${tokenQs}`,
      {
        headers: {
          Authorization: authCtx.authHeader,
          Accept: "application/json",
        },
        cache: "no-store",
      }
    );

    let issues: JiraSearchResponse["issues"] = [];
    let nextPageToken: string | null = null;
    let nextStartAt: number | null = null;
    let hasMore = false;

    if (!response.ok) {
      // If reporter = "email" failed with 400 (because this brand-new user has never created a Jira ticket yet),
      // try searching by description tag or return an empty ticket list for this new user
      if (response.status === 400 && authCtx.userEmail) {
        const cleanEmail = authCtx.userEmail.replace(/"/g, '\\"');
        const descJql = `description ~ "${cleanEmail}" ORDER BY created DESC`;
        const descRes = await fetch(
          `${authCtx.baseUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(
            descJql
          )}&maxResults=${limitParam}&fields=${fields}${tokenQs}`,
          {
            headers: {
              Authorization: authCtx.authHeader,
              Accept: "application/json",
            },
            cache: "no-store",
          }
        );
        if (descRes.ok) {
          const descData = (await descRes.json()) as JiraSearchResponse;
          issues = descData.issues || [];
          nextPageToken = descData.nextPageToken || null;
          hasMore = Boolean(descData.nextPageToken) && descData.isLast !== true;
        } else {
          return emptyResponse();
        }
      } else {
        // Fallback standard search endpoint for Jira Cloud
        const fallbackResponse = await fetch(
          `${authCtx.baseUrl}/rest/api/3/search?jql=${encodeURIComponent(
            jql
          )}&startAt=${startAtParam}&maxResults=${limitParam}&fields=${fields}`,
          {
            headers: {
              Authorization: authCtx.authHeader,
              Accept: "application/json",
            },
            cache: "no-store",
          }
        );

        if (fallbackResponse.ok) {
          const fallbackData = (await fallbackResponse.json()) as JiraSearchResponse;
          issues = fallbackData.issues || [];
          const nextOffset = (fallbackData.startAt ?? startAtParam) + issues.length;
          hasMore =
            typeof fallbackData.total === "number"
              ? nextOffset < fallbackData.total
              : issues.length === limitParam;
          nextStartAt = hasMore ? nextOffset : null;
        } else {
          const errData = await response.json().catch(() => ({}));
          console.warn("Jira search API returned error:", errData);
          return emptyResponse();
        }
      }
    } else {
      const data = (await response.json()) as JiraSearchResponse;
      issues = data.issues || [];
      nextPageToken = data.nextPageToken || null;
      hasMore = Boolean(data.nextPageToken) && data.isLast !== true;
    }

    const hostUrl =
      authCtx.siteUrl ||
      process.env.JIRA_BASE_URL?.replace(/\/+$/, "") ||
      "https://emsmc1.atlassian.net";

    const mappedTickets: TicketItem[] = issues.map((issue) => {
      const catKey = resolveStatusCategory(
        issue.fields.status?.statusCategory?.key,
        issue.fields.status?.name
      );

      const orgNames = (issue.fields.organizations || [])
        .map((org) => org.name?.trim())
        .filter((name): name is string => Boolean(name));
      const clientName = orgNames.length > 0 ? orgNames.join(", ") : null;

      const jsmRt = issue.fields.customfield_10010?.requestType;
      const rtIcons = jsmRt?.icon?._links?.iconUrls;
      const resolvedTypeName =
        jsmRt?.name || issue.fields.issuetype?.name || "Service Request";
      const resolvedTypeIcon =
        rtIcons?.["48x48"] ||
        rtIcons?.["24x24"] ||
        rtIcons?.["16x16"] ||
        issue.fields.issuetype?.iconUrl;

      return {
        id: issue.id,
        key: issue.key,
        summary: issue.fields.summary || "Untitled request",
        status: issue.fields.status?.name || "Unknown",
        statusCategory: catKey,
        statusCategoryName:
          issue.fields.status?.statusCategory?.name ||
          (catKey === "done"
            ? "Done"
            : catKey === "new"
            ? "To Do"
            : "In Progress"),
        type: resolvedTypeName,
        typeIconUrl: resolvedTypeIcon,
        clientName: clientName,
        organization: clientName,
        created: issue.fields.created || null,
        updated: issue.fields.updated || null,
        projectId: issue.fields.project?.id || null,
        projectName: issue.fields.project?.name || null,
        projectKey: issue.fields.project?.key || null,
        priority: {
          name: issue.fields.priority?.name || "Medium",
          iconUrl: issue.fields.priority?.iconUrl,
        },
        reporter: {
          displayName: issue.fields.reporter?.displayName,
          emailAddress: issue.fields.reporter?.emailAddress,
          avatarUrl: issue.fields.reporter?.avatarUrls?.["48x48"],
        },
        assignee: {
          displayName: issue.fields.assignee?.displayName,
          emailAddress: issue.fields.assignee?.emailAddress,
          avatarUrl: issue.fields.assignee?.avatarUrls?.["48x48"],
        },
        resolution: issue.fields.resolution
          ? {
              name: issue.fields.resolution.name,
              date: issue.fields.resolution.date,
            }
          : undefined,
        portalUrl: `${hostUrl}/servicedesk/customer/user/requests?issueKey=${encodeURIComponent(
          issue.key
        )}`,
        backendUrl: `${hostUrl}/browse/${encodeURIComponent(issue.key)}`,
      };
    });

    if (paginateMode) {
      return NextResponse.json<PaginatedTicketsResponse>({
        tickets: mappedTickets,
        nextPageToken,
        nextStartAt,
        hasMore,
      });
    }

    const resHeaders: Record<string, string> = {
      "X-Has-More": String(hasMore),
    };
    if (nextPageToken) {
      resHeaders["X-Next-Page-Token"] = nextPageToken;
    }
    if (nextStartAt !== null) {
      resHeaders["X-Next-Start-At"] = String(nextStartAt);
    }

    return NextResponse.json(mappedTickets, { headers: resHeaders });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error("Tickets GET error:", error);
    return NextResponse.json(
      { error: "Failed to load tickets", details: message },
      { status: 500 },
    );
  }
}
