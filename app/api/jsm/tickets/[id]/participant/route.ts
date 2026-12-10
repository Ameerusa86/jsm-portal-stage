import { NextResponse } from "next/server";
import { getJiraAuthContext } from "@/lib/jira";
import { TicketParticipant } from "@/types/jsm";

interface ParticipantPayload {
  accountId?: string;
  email?: string;
  displayName?: string;
  avatarUrl?: string;
}

interface JiraUserSearchResult {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
  avatarUrls?: Record<string, string>;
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
    const payload = (await req.json()) as ParticipantPayload;
    let resolvedAccountId = payload.accountId?.trim() || "";
    const email = payload.email?.trim() || "";
    let resolvedDisplayName = payload.displayName?.trim() || "";
    let resolvedAvatarUrl = payload.avatarUrl?.trim() || undefined;
    let resolvedEmail = email || undefined;

    if (!resolvedAccountId && !email) {
      return NextResponse.json(
        { error: "A colleague selection or email address is required." },
        { status: 400 }
      );
    }

    const commonHeaders: Record<string, string> = {
      Authorization: authCtx.authHeader,
      Accept: "application/json",
      "Content-Type": "application/json",
    };

    // 1. Resolve accountId via Jira user search when only email was supplied
    if (!resolvedAccountId && email) {
      try {
        const searchRes = await fetch(
          `${authCtx.baseUrl}/rest/api/3/user/search?query=${encodeURIComponent(
            email
          )}&maxResults=10`,
          {
            headers: {
              Authorization: authCtx.authHeader,
              Accept: "application/json",
            },
            cache: "no-store",
          }
        );

        if (searchRes.ok) {
          const users = (await searchRes.json()) as JiraUserSearchResult[];
          if (Array.isArray(users) && users.length > 0) {
            const exact =
              users.find(
                (u) =>
                  u.emailAddress &&
                  u.emailAddress.toLowerCase() === email.toLowerCase()
              ) || users[0];

            if (exact?.accountId) {
              resolvedAccountId = exact.accountId;
              resolvedDisplayName =
                resolvedDisplayName || exact.displayName || email;
              resolvedEmail = exact.emailAddress || resolvedEmail;
              resolvedAvatarUrl =
                resolvedAvatarUrl || exact.avatarUrls?.["48x48"];
            }
          }
        }
      } catch {
        // Proceed to JSM customer provisioning fallback
      }
    }

    // 2. If still no accountId for an email address, try creating/fetching JSM customer
    if (!resolvedAccountId && email) {
      try {
        const custRes = await fetch(
          `${authCtx.baseUrl}/rest/servicedeskapi/customer`,
          {
            method: "POST",
            headers: {
              ...commonHeaders,
              "X-ExperimentalApi": "opt-in",
            },
            body: JSON.stringify({
              email,
              displayName: resolvedDisplayName || email.split("@")[0],
            }),
          }
        );
        if (custRes.ok) {
          const cust = (await custRes.json()) as {
            accountId?: string;
            displayName?: string;
            emailAddress?: string;
          };
          if (cust.accountId) {
            resolvedAccountId = cust.accountId;
            resolvedDisplayName =
              resolvedDisplayName || cust.displayName || email;
            resolvedEmail = cust.emailAddress || resolvedEmail;
          }
        }
      } catch {
        // Ignore customer provisioning error and fall through
      }
    }

    const encodedKey = encodeURIComponent(ticketKey);
    let added = false;
    let lastErrorText = "";

    // 3. Primary JSM Request Participant API (using accountIds when available)
    if (resolvedAccountId) {
      const jsmRes = await fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/participant`,
        {
          method: "POST",
          headers: commonHeaders,
          body: JSON.stringify({ accountIds: [resolvedAccountId] }),
        }
      );

      if (jsmRes.ok) {
        added = true;
        try {
          const data = (await jsmRes.json()) as {
            values?: JiraUserSearchResult[];
          };
          const match = data.values?.find(
            (v) => v.accountId === resolvedAccountId
          );
          if (match) {
            resolvedDisplayName =
              match.displayName || resolvedDisplayName || "Participant";
            resolvedEmail = match.emailAddress || resolvedEmail;
            resolvedAvatarUrl =
              match.avatarUrls?.["48x48"] || resolvedAvatarUrl;
          }
        } catch {
          // Ignore non-JSON body on 200/204
        }
      } else {
        lastErrorText = await jsmRes.text().catch(() => jsmRes.statusText);
      }
    }

    // 4. Fallback: Jira Core customfield_10002 (Request Participants) update when accountId is known
    if (!added && resolvedAccountId) {
      const coreRes = await fetch(
        `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}`,
        {
          method: "PUT",
          headers: commonHeaders,
          body: JSON.stringify({
            update: {
              customfield_10002: [{ add: { accountId: resolvedAccountId } }],
            },
          }),
        }
      );

      if (coreRes.ok) {
        added = true;
      } else if (!lastErrorText) {
        lastErrorText = await coreRes.text().catch(() => coreRes.statusText);
      }
    }

    // 5. Legacy email fallback if accountId could not be resolved
    if (!added && email) {
      const emailRes = await fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/participant`,
        {
          method: "POST",
          headers: commonHeaders,
          body: JSON.stringify({ emails: [email] }),
        }
      );
      if (emailRes.ok) {
        added = true;
      } else {
        lastErrorText = await emailRes.text().catch(() => emailRes.statusText);
      }
    }

    if (!added) {
      let cleanMsg = "Could not add participant to this request.";
      try {
        const parsed = JSON.parse(lastErrorText) as {
          errorMessage?: string;
          message?: string;
        };
        cleanMsg = parsed.errorMessage || parsed.message || cleanMsg;
      } catch {
        if (lastErrorText && lastErrorText.length < 180) {
          cleanMsg = lastErrorText;
        }
      }
      return NextResponse.json({ error: cleanMsg }, { status: 400 });
    }

    const participant: TicketParticipant = {
      accountId: resolvedAccountId || undefined,
      displayName: resolvedDisplayName || email || "Participant",
      emailAddress: resolvedEmail,
      avatarUrl: resolvedAvatarUrl,
    };

    return NextResponse.json({ success: true, participant });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to add participant";
    console.error("Participant API error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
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
    const body = (await req.json().catch(() => ({}))) as {
      accountId?: string;
    };
    const url = new URL(req.url);
    const accountId =
      body.accountId?.trim() || url.searchParams.get("accountId")?.trim() || "";

    if (!accountId) {
      return NextResponse.json(
        { error: "Participant accountId is required to remove." },
        { status: 400 }
      );
    }

    const commonHeaders: Record<string, string> = {
      Authorization: authCtx.authHeader,
      Accept: "application/json",
      "Content-Type": "application/json",
    };

    const encodedKey = encodeURIComponent(ticketKey);

    const jsmRes = await fetch(
      `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/participant`,
      {
        method: "DELETE",
        headers: commonHeaders,
        body: JSON.stringify({ accountIds: [accountId] }),
      }
    );

    if (jsmRes.ok) {
      return NextResponse.json({ success: true });
    }

    // Fallback to Jira Core customfield_10002 removal
    const coreRes = await fetch(
      `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}`,
      {
        method: "PUT",
        headers: commonHeaders,
        body: JSON.stringify({
          update: {
            customfield_10002: [{ remove: { accountId } }],
          },
        }),
      }
    );

    if (coreRes.ok) {
      return NextResponse.json({ success: true });
    }

    return NextResponse.json(
      { error: "Unable to remove participant from this request." },
      { status: 400 }
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to remove participant";
    console.error("Participant DELETE error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
