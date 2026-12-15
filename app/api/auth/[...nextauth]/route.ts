import { NextRequest } from "next/server";
import { handlers, consumeLastAuthDiagnostic } from "@/auth";

async function withAuthDiagnostics(
  req: NextRequest,
  handler: (req: NextRequest) => Promise<Response>,
): Promise<Response> {
  const res = await handler(req);
  const diag = consumeLastAuthDiagnostic();
  if (!diag) return res;

  // Case 1: 302/307 redirect to /login?error=...
  const location = res.headers.get("Location");
  if (location && location.includes("/login") && location.includes("error=")) {
    try {
      const url = new URL(location, req.url);
      if (!url.searchParams.has("diag")) {
        url.searchParams.set("diag", diag);
        const headers = new Headers(res.headers);
        headers.set("Location", url.toString());
        return new Response(res.body, {
          status: res.status,
          statusText: res.statusText,
          headers,
        });
      }
    } catch {
      return res;
    }
  }

  // Case 2: JSON { url: ".../login?error=..." } when X-Auth-Return-Redirect is set
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const cloned = res.clone();
      const data = (await cloned.json()) as { url?: string };
      if (
        typeof data?.url === "string" &&
        data.url.includes("/login") &&
        data.url.includes("error=")
      ) {
        const url = new URL(data.url, req.url);
        if (!url.searchParams.has("diag")) {
          url.searchParams.set("diag", diag);
          return Response.json(
            { ...data, url: url.toString() },
            { status: res.status, headers: res.headers },
          );
        }
      }
    } catch {
      return res;
    }
  }

  return res;
}

export async function GET(req: NextRequest) {
  return withAuthDiagnostics(req, handlers.GET);
}

export async function POST(req: NextRequest) {
  return withAuthDiagnostics(req, handlers.POST);
}
