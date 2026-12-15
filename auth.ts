import NextAuth, { customFetch } from "next-auth";
import Atlassian from "next-auth/providers/atlassian";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import type { JWT } from "next-auth/jwt";

interface RefreshedTokenFields {
  accessToken?: string;
  expiresAt?: number;
  refreshToken?: string;
  error?: JWT["error"];
}

const REFRESH_DEDUPE_GRACE_MS = 60_000;
const refreshRotationCache = new Map<
  string,
  { promise: Promise<RefreshedTokenFields>; expiresAt: number }
>();

/**
 * Refreshes an expired Atlassian OAuth access token using the stored refresh token.
 * Note: Atlassian employs one-time rotating refresh tokens. Concurrent requests
 * (such as an article loading 10+ proxied images simultaneously right when the token expires)
 * share the in-flight/recent rotation result to prevent invalid_grant 401 races.
 */
async function refreshAccessToken(token: JWT): Promise<JWT> {
  const clientId =
    process.env.AUTH_ATLASSIAN_ID || process.env.ATLASSIAN_CLIENT_ID;
  const clientSecret =
    process.env.AUTH_ATLASSIAN_SECRET || process.env.ATLASSIAN_CLIENT_SECRET;

  const refreshKey = token.refreshToken;
  if (!refreshKey || !clientId || !clientSecret) {
    return {
      ...token,
      error: "MissingRefreshTokenOrCredentials",
    };
  }

  const now = Date.now();
  for (const [key, entry] of refreshRotationCache.entries()) {
    if (entry.expiresAt <= now) {
      refreshRotationCache.delete(key);
    }
  }

  let cached = refreshRotationCache.get(refreshKey);
  if (!cached) {
    const promise = (async (): Promise<RefreshedTokenFields> => {
      try {
        const response = await fetch("https://auth.atlassian.com/oauth/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            grant_type: "refresh_token",
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshKey,
          }),
        });

        const refreshedTokens = await response.json();

        if (!response.ok) {
          throw refreshedTokens;
        }

        return {
          accessToken: refreshedTokens.access_token,
          expiresAt: Math.floor(
            Date.now() / 1000 + (refreshedTokens.expires_in || 3600),
          ),
          refreshToken: refreshedTokens.refresh_token ?? refreshKey,
          error: undefined,
        };
      } catch (error: unknown) {
        console.error("Error refreshing Atlassian access token:", error);
        refreshRotationCache.delete(refreshKey);
        return {
          error: "RefreshAccessTokenError",
        };
      }
    })();

    cached = {
      promise,
      expiresAt: now + REFRESH_DEDUPE_GRACE_MS,
    };
    refreshRotationCache.set(refreshKey, cached);
  }

  const refreshedFields = await cached.promise;
  return {
    ...token,
    ...refreshedFields,
  };
}

/**
 * Resolves the target Atlassian Cloud site from accessible-resources,
 * strictly and exclusively targeting the Jira PRODUCTION environment (emsmc1.atlassian.net).
 * Any sandbox site is strictly rejected and ignored.
 */
export function resolveTargetResource(
  resources: Array<{ id: string; url: string; name: string }>,
  configuredBaseUrl = "https://emsmc1.atlassian.net",
): { id: string; url: string; name: string } | undefined {
  if (!resources || resources.length === 0) return undefined;

  // 1. Strictly filter OUT any sandbox resource
  const prodResources = resources.filter((r) => {
    const urlLower = (r.url || "").toLowerCase();
    const nameLower = (r.name || "").toLowerCase();
    return !urlLower.includes("sandbox") && !nameLower.includes("sandbox");
  });

  // Pure Production Policy: Never fall back to sandbox resources under any condition
  if (prodResources.length === 0) {
    console.warn(
      "⚠️ [Atlassian Production OAuth] No production Jira resource found in accessible-resources. All sandbox sites are strictly rejected.",
    );
    return undefined;
  }

  const candidates = prodResources;

  // 2. Exact match against configuredBaseUrl if specified
  const targetHost = configuredBaseUrl
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0];

  const hostMatch = candidates.find((r) => {
    const resHost = (r.url || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0];
    return resHost === targetHost;
  });

  if (hostMatch) return hostMatch;

  // 3. Fallback to first non-sandbox candidate
  return candidates[0];
}

const ALLOWED_EMAIL_DOMAIN = "emsmc.com";

/**
 * Validates that an email address belongs strictly to the allowed organization domain (@emsmc.com).
 */
export function isAllowedEmail(email?: string | null): boolean {
  if (!email || typeof email !== "string") return false;
  const normalized = email.trim().toLowerCase();
  const parts = normalized.split("@");
  return (
    parts.length === 2 &&
    parts[0].length > 0 &&
    parts[1] === ALLOWED_EMAIL_DOMAIN
  );
}

const authSecret =
  process.env.AUTH_SECRET ||
  process.env.NEXTAUTH_SECRET ||
  "development-secret-for-production-portal";

function cleanEnvValue(value?: string): string {
  if (!value) return "";
  const trimmed = value.trim().replace(/^["']|["']$/g, "").trim();
  if (/^your[_-]/i.test(trimmed) || /^<.*>$/.test(trimmed)) {
    return "";
  }
  return trimmed;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes the Microsoft Entra ID OIDC issuer URL so common Azure Portal / Auth.js doc
 * copy-paste pitfalls (trailing slashes like `/v2.0/`, `/.well-known/openid-configuration`,
 * missing `/v2.0`, or bare Tenant GUIDs) never break OIDC discovery validation.
 */
export function resolveMicrosoftIssuer(
  rawIssuer?: string,
  rawTenantId?: string,
): string {
  let candidate = cleanEnvValue(rawIssuer);
  const tenantId = cleanEnvValue(rawTenantId);

  if (candidate) {
    // Allow pasting a bare Tenant GUID into AUTH_MICROSOFT_ENTRA_ID_ISSUER
    if (UUID_REGEX.test(candidate)) {
      return `https://login.microsoftonline.com/${candidate.toLowerCase()}/v2.0`;
    }

    // Strip accidental /.well-known/openid-configuration suffix and trailing slashes
    candidate = candidate
      .replace(/\/\.well-known\/openid-configuration\/?$/i, "")
      .replace(/\/+$/, "");

    // Convert legacy v1 sts.windows.net/<tenant> or missing /v2.0 to v2.0 endpoint
    const stsMatch = candidate.match(
      /^https:\/\/sts\.windows\.net\/([^/]+)$/i,
    );
    if (stsMatch?.[1]) {
      candidate = `https://login.microsoftonline.com/${stsMatch[1]}/v2.0`;
    }

    const msHostMatch = candidate.match(
      /^https:\/\/login\.microsoftonline\.com\/([^/]+)(?:\/v2\.0)?$/i,
    );
    if (msHostMatch?.[1]) {
      const segment = msHostMatch[1];
      if (
        !UUID_REGEX.test(segment) &&
        segment !== "organizations" &&
        segment !== "common" &&
        segment !== "consumers"
      ) {
        console.warn(
          `⚠️ [Microsoft Entra ID] Issuer tenant segment "${segment}" is not a UUID GUID. Microsoft OIDC discovery returns the tenant GUID in its issuer claim, so use your Directory (tenant) ID GUID instead of "${segment}".`,
        );
      }
      return `https://login.microsoftonline.com/${
        UUID_REGEX.test(segment) ? segment.toLowerCase() : segment
      }/v2.0`;
    }

    return candidate;
  }

  if (tenantId) {
    if (
      !UUID_REGEX.test(tenantId) &&
      tenantId !== "organizations" &&
      tenantId !== "common" &&
      tenantId !== "consumers"
    ) {
      console.warn(
        `⚠️ [Microsoft Entra ID] AUTH_MICROSOFT_ENTRA_ID_TENANT_ID ("${tenantId}") is not a UUID GUID. Use your Directory (tenant) ID GUID from Azure Portal -> Microsoft Entra ID -> Overview.`,
      );
    }
    const normalizedTenant = UUID_REGEX.test(tenantId)
      ? tenantId.toLowerCase()
      : tenantId;
    return `https://login.microsoftonline.com/${normalizedTenant}/v2.0`;
  }

  return "https://login.microsoftonline.com/organizations/v2.0";
}

const clientId = cleanEnvValue(
  process.env.AUTH_ATLASSIAN_ID || process.env.ATLASSIAN_CLIENT_ID,
);
const clientSecret = cleanEnvValue(
  process.env.AUTH_ATLASSIAN_SECRET || process.env.ATLASSIAN_CLIENT_SECRET,
);

const msClientId = cleanEnvValue(
  process.env.AUTH_MICROSOFT_ENTRA_ID_ID ||
    process.env.AZURE_AD_CLIENT_ID ||
    process.env.MICROSOFT_CLIENT_ID,
);
const msClientSecret = cleanEnvValue(
  process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET ||
    process.env.AZURE_AD_CLIENT_SECRET ||
    process.env.MICROSOFT_CLIENT_SECRET,
);
const msTenantId = cleanEnvValue(
  process.env.AUTH_MICROSOFT_ENTRA_ID_TENANT_ID ||
    process.env.AZURE_AD_TENANT_ID ||
    process.env.MICROSOFT_TENANT_ID,
);
const msIssuer = resolveMicrosoftIssuer(
  process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
  msTenantId,
);
const isMicrosoftConfigured = Boolean(msClientId && msClientSecret);

const isMicrosoftSecretUuid = UUID_REGEX.test(msClientSecret);

if (!isMicrosoftConfigured) {
  console.warn(
    "⚠️ [Microsoft Entra ID] AUTH_MICROSOFT_ENTRA_ID_ID or AUTH_MICROSOFT_ENTRA_ID_SECRET is not set. Configure them in .env.local to enable Sign In with Microsoft 365.",
  );
} else if (isMicrosoftSecretUuid) {
  console.warn(
    "🚨 [Microsoft Entra ID] AUTH_MICROSOFT_ENTRA_ID_SECRET is formatted like a UUID! In Azure Portal -> Certificates & secrets, make sure you copied the client secret 'Value' column, NOT the 'Secret ID' UUID.",
  );
}

let lastAuthDiagnosticCode: string | null = null;

/**
 * Extracts only safe, non-sensitive error identifiers (such as public Microsoft AADSTS
 * error numbers or standard OAuth error codes) from an Auth.js error so `/login` can
 * display actionable troubleshooting guidance without exposing secrets.
 */
function extractSafeDiagnosticCode(error: unknown): string | null {
  try {
    const serialized = JSON.stringify(
      error,
      Object.getOwnPropertyNames(error as object),
    );
    const aadMatch = serialized.match(/AADSTS\d+/i);
    if (aadMatch?.[0]) {
      return isMicrosoftSecretUuid &&
        aadMatch[0].toUpperCase() === "AADSTS7000215"
        ? "AADSTS7000215_UUID"
        : aadMatch[0].toUpperCase();
    }

    const cause = (error as { cause?: Record<string, unknown> })?.cause;
    const oauthErr =
      typeof cause?.error === "string" ? cause.error : undefined;
    if (oauthErr && /^[a-z0-9_.-]+$/i.test(oauthErr)) {
      if (oauthErr === "invalid_client" && isMicrosoftSecretUuid) {
        return "SECRET_IS_UUID";
      }
      return oauthErr;
    }

    const msg =
      error instanceof Error ? error.message : String(error ?? "");
    if (/issuer/i.test(msg)) return "ISSUER_MISMATCH";
    if (/pkce|state|nonce|InvalidCheck/i.test(msg)) return "COOKIE_CHECK_FAILED";
  } catch {
    // Ignore serialization issues
  }
  return isMicrosoftSecretUuid ? "SECRET_IS_UUID" : null;
}

export function recordAuthDiagnosticFromText(
  rawText?: string | null,
  oauthError?: string | null,
): void {
  if (rawText) {
    const aadMatch = rawText.match(/AADSTS\d+/i);
    if (aadMatch?.[0]) {
      const code = aadMatch[0].toUpperCase();
      lastAuthDiagnosticCode =
        isMicrosoftSecretUuid && code === "AADSTS7000215"
          ? "AADSTS7000215_UUID"
          : code;
      return;
    }
  }
  if (oauthError && /^[a-z0-9_.-]+$/i.test(oauthError)) {
    lastAuthDiagnosticCode =
      oauthError === "invalid_client" && isMicrosoftSecretUuid
        ? "SECRET_IS_UUID"
        : oauthError;
  }
}

export function consumeLastAuthDiagnostic(): string | null {
  const code = lastAuthDiagnosticCode;
  lastAuthDiagnosticCode = null;
  return code;
}

const msOAuthScopes =
  cleanEnvValue(process.env.MICROSOFT_OAUTH_SCOPES) || "openid User.Read";

// Request ONLY User Identity ("read:me offline_access") by default so that
// employees/customers WITHOUT a paid Jira, JSM Agent, or Confluence seat
// never get blocked by Atlassian's "Access Denied" product license screen.
// All backend Jira/JSM/Confluence API requests execute via the Service Account
// (JIRA_USER_EMAIL + JIRA_API_TOKEN) on behalf of the authenticated user.
const oauthScopes =
  process.env.ATLASSIAN_OAUTH_SCOPES || "read:me offline_access";

function createMicrosoftEntraProvider() {
  const provider = MicrosoftEntraID({
    clientId: msClientId,
    clientSecret: msClientSecret,
    issuer: msIssuer,
    client: {
      token_endpoint_auth_method: "client_secret_post",
    },
    authorization: {
      params: {
        scope: msOAuthScopes,
        prompt: "select_account",
      },
    },
    async profile(profile, tokens) {
      const entraProfile = profile as {
        sub: string;
        oid?: string;
        name?: string;
        given_name?: string;
        family_name?: string;
        email?: string;
        preferred_username?: string;
        upn?: string;
      };

      const pickEmail = (
        ...candidates: Array<string | undefined | null>
      ): string | null => {
        const valid = candidates
          .filter(
            (c): c is string => typeof c === "string" && c.includes("@"),
          )
          .map((c) => c.trim().toLowerCase());
        return valid.find((c) => isAllowedEmail(c)) || valid[0] || null;
      };

      let email = pickEmail(
        entraProfile.email,
        entraProfile.preferred_username,
        entraProfile.upn,
      );
      let displayName =
        entraProfile.name ||
        [entraProfile.given_name, entraProfile.family_name]
          .filter(Boolean)
          .join(" ") ||
        null;

      // Fallback to Microsoft Graph /me if id_token omitted email or display name
      if ((!email || !displayName) && tokens.access_token) {
        try {
          const meRes = await fetch(
            "https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName",
            {
              headers: {
                Authorization: `Bearer ${tokens.access_token}`,
                Accept: "application/json",
              },
            },
          );
          if (meRes.ok) {
            const me = (await meRes.json()) as {
              displayName?: string;
              mail?: string;
              userPrincipalName?: string;
            };
            email = email || pickEmail(me.mail, me.userPrincipalName);
            displayName = displayName || me.displayName || null;
          }
        } catch {
          // Ignore Graph /me fallback errors; id_token claims are still checked
        }
      }

      // Fetch compact 48x48 avatar from Graph, guarding against oversized payloads
      // so encrypted JWT session cookies never exceed browser header limits (HTTP 431)
      let image: string | null = null;
      if (tokens.access_token && typeof Buffer !== "undefined") {
        try {
          const photoRes = await fetch(
            "https://graph.microsoft.com/v1.0/me/photos/48x48/$value",
            {
              headers: {
                Authorization: `Bearer ${tokens.access_token}`,
              },
            },
          );
          if (photoRes.ok) {
            const pictureBuffer = await photoRes.arrayBuffer();
            if (
              pictureBuffer.byteLength > 0 &&
              pictureBuffer.byteLength <= 3072
            ) {
              const pictureBase64 =
                Buffer.from(pictureBuffer).toString("base64");
              image = `data:image/jpeg;base64,${pictureBase64}`;
            }
          }
        } catch {
          // User may not have a profile photo in Exchange/Entra ID
        }
      }

      return {
        id: entraProfile.oid || entraProfile.sub,
        name: displayName || email?.split("@")[0] || "Portal User",
        email,
        image,
      };
    },
  });

  // Wrap MicrosoftEntraID's built-in customFetch so raw Microsoft /token AADSTS
  // error codes are captured before @auth/core discards responseJson.error_description
  const baseFetch = provider[customFetch];
  provider[customFetch] = async (...args: Parameters<typeof fetch>) => {
    const res = baseFetch ? await baseFetch(...args) : await fetch(...args);
    const reqUrl =
      args[0] instanceof Request
        ? args[0].url
        : args[0] instanceof URL
          ? args[0].toString()
          : String(args[0]);

    if (!res.ok || reqUrl.includes("/oauth2/v2.0/token")) {
      try {
        const bodyText = await res.clone().text();
        if (!res.ok || bodyText.includes('"error"')) {
          let oauthErr: string | undefined;
          try {
            const parsed = JSON.parse(bodyText) as {
              error?: string;
              error_description?: string;
            };
            oauthErr = parsed.error;
            if (parsed.error || parsed.error_description) {
              console.error(
                "[Microsoft Entra ID Token Error]",
                res.status,
                parsed.error,
                parsed.error_description,
              );
            }
          } catch {
            // Non-JSON error body
          }
          recordAuthDiagnosticFromText(bodyText, oauthErr);
        }
      } catch {
        // Ignore clone read errors
      }
    }

    return res;
  };

  return provider;
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: authSecret,
  trustHost: true,
  pages: {
    signIn: "/login",
    error: "/login",
  },
  logger: {
    error(error) {
      const diag = extractSafeDiagnosticCode(error);
      if (diag && !lastAuthDiagnosticCode) {
        lastAuthDiagnosticCode = diag;
      }
      console.error("[auth][error]", error);
    },
  },
  providers: [
    ...(isMicrosoftConfigured ? [createMicrosoftEntraProvider()] : []),
    Atlassian({
      clientId,
      clientSecret,
      authorization: {
        params: {
          scope: oauthScopes,
          prompt: "consent",
          audience: "api.atlassian.com",
        },
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      const oidcProfile = profile as
        | {
            email?: string;
            email_verified?: boolean;
            preferred_username?: string;
            upn?: string;
          }
        | undefined;

      if (oidcProfile?.email_verified === false) {
        console.warn(
          `🚫 [Auth] Rejected unverified email login attempt via ${account?.provider || "oauth"}.`,
        );
        return false;
      }

      const candidateEmail =
        account?.provider === "microsoft-entra-id"
          ? user?.email ||
            oidcProfile?.email ||
            oidcProfile?.preferred_username ||
            oidcProfile?.upn
          : user?.email || oidcProfile?.email;

      if (!isAllowedEmail(candidateEmail)) {
        console.warn(
          `🚫 [Auth] Rejected sign-in for unauthorized email domain (${candidateEmail || "unknown"}) via ${account?.provider || "oauth"}. Only @${ALLOWED_EMAIL_DOMAIN} is allowed.`,
        );
        return false;
      }

      return true;
    },
    async jwt({ token, account, profile, user }) {
      const configuredBaseUrl = (
        process.env.JIRA_BASE_URL &&
        !process.env.JIRA_BASE_URL.includes("sandbox")
          ? process.env.JIRA_BASE_URL
          : "https://emsmc1.atlassian.net"
      )
        .trim()
        .replace(/\/+$/, "");

      // 1a. Microsoft 365 / Entra ID SSO login (for all company employees, no Jira license required)
      if (account?.provider === "microsoft-entra-id") {
        const oidcProfile = profile as
          | {
              email?: string;
              preferred_username?: string;
              upn?: string;
              name?: string;
              sub?: string;
            }
          | undefined;

        const resolvedEmail = (
          user?.email ||
          oidcProfile?.email ||
          oidcProfile?.preferred_username ||
          oidcProfile?.upn ||
          token.email ||
          ""
        )
          .trim()
          .toLowerCase();

        token.email = resolvedEmail || token.email;
        token.name = user?.name || oidcProfile?.name || token.name;
        token.accountId =
          user?.id || account.providerAccountId || oidcProfile?.sub || token.sub;
        token.siteUrl = configuredBaseUrl;
        // Do not store Microsoft OAuth tokens in Atlassian token fields
        token.accessToken = undefined;
        token.refreshToken = undefined;
        token.expiresAt = undefined;
        token.error = undefined;
        return token;
      }

      // 1b. Initial Atlassian OAuth login: extract tokens and retrieve Production Cloud ID (if site scopes are used)
      if (account) {
        const atlassianProfile = profile as { email?: string; name?: string } | undefined;
        token.email = user?.email || atlassianProfile?.email || token.email;
        token.name = user?.name || atlassianProfile?.name || token.name;
        token.accessToken = account.access_token;
        token.refreshToken = account.refresh_token;
        token.expiresAt = account.expires_at;
        token.accountId = account.providerAccountId || token.sub;
        token.siteUrl = configuredBaseUrl;

        console.log(
          "\n========================================================",
        );
        console.log("🔐 [Atlassian Production OAuth] Login event detected");
        console.log(`   Target Production URL:    "${configuredBaseUrl}"`);
        console.log(
          `   OAuth Client ID:          "${clientId ? clientId.substring(0, 10) + "..." : "Not set"}"`,
        );
        console.log(`   OAuth Scopes:             "${oauthScopes}"`);

        // Fetch accessible resources only if product scopes beyond read:me are requested
        const hasProductScopes =
          oauthScopes.includes("jira") ||
          oauthScopes.includes("servicedesk") ||
          oauthScopes.includes("confluence");

        try {
          if (account.access_token && hasProductScopes) {
            const res = await fetch(
              "https://api.atlassian.com/oauth/token/accessible-resources",
              {
                headers: {
                  Authorization: `Bearer ${account.access_token}`,
                  Accept: "application/json",
                },
              },
            );

            if (res.ok) {
              const resources = (await res.json()) as Array<{
                id: string;
                url: string;
                name: string;
              }>;
              if (Array.isArray(resources) && resources.length > 0) {
                token.accessibleResources = resources;
                const targetResource = resolveTargetResource(
                  resources,
                  configuredBaseUrl,
                );

                if (targetResource) {
                  token.cloudId = targetResource.id;
                  token.siteUrl = targetResource.url.replace(/\/+$/, "");
                } else {
                  token.cloudId = undefined;
                  token.siteUrl = configuredBaseUrl;
                }
              }
            }
          } else {
            console.log(
              "   ℹ️ Identity-only OAuth active (read:me). Backend API calls will use Service Account Basic Auth.",
            );
          }
        } catch (err: unknown) {
          console.error(
            "   ❌ Error fetching Atlassian accessible resources:",
            err,
          );
        }
        console.log(
          "========================================================\n",
        );

        // Force sanitation: token.siteUrl MUST NOT be sandbox
        if (!token.siteUrl || token.siteUrl.includes("sandbox")) {
          token.siteUrl = "https://emsmc1.atlassian.net";
        }

        return token;
      }

      // Safety check on existing tokens: purge any legacy sandbox siteUrl and reject non-@emsmc.com sessions
      if (!token.siteUrl || token.siteUrl.includes("sandbox")) {
        token.siteUrl = "https://emsmc1.atlassian.net";
      }

      if (!isAllowedEmail(token.email)) {
        return {
          ...token,
          error: "AccessDenied",
        };
      }

      // 2. If session does not use Atlassian refresh tokens (e.g. Microsoft Entra ID SSO), return as-is
      if (!token.expiresAt || !token.refreshToken) {
        return token;
      }

      // 3. Return current Atlassian token if it has not expired yet (with 60-second safety window)
      if (Date.now() < token.expiresAt * 1000 - 60000) {
        return token;
      }

      // 4. Token expired -> refresh it
      return refreshAccessToken(token);
    },
    async session({ session, token }) {
      session.accessToken = token.accessToken;
      session.cloudId = token.cloudId;
      if (session.user && (token.accountId || token.sub)) {
        session.user.id = (token.accountId || token.sub) as string;
      }
      session.siteUrl =
        token.siteUrl && !token.siteUrl.includes("sandbox")
          ? token.siteUrl
          : "https://emsmc1.atlassian.net";
      session.error = token.error;
      session.accessibleResources = token.accessibleResources;
      return session;
    },
  },
});
