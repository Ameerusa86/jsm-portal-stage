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
    accountId?: string;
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
    accountId?: string;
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
  renderedBody?: {
    html?: string;
  };
  created?: { iso8601?: string; friendly?: string } | string;
  author?: {
    accountId?: string;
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
    accountId?: string;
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
    accountId?: string;
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  assignee?: {
    accountId?: string;
    displayName?: string;
    emailAddress?: string;
    avatarUrls?: Record<string, string>;
  };
  project?: { name?: string; key?: string };
  organizations?: Array<{ id?: string; name?: string }>;
  resolution?: { name?: string; date?: string };
  attachment?: JiraAttachmentRaw[];
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  hellip: "…",
  rarr: "→",
  larr: "←",
  copy: "©",
  reg: "®",
  trade: "™",
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&([a-zA-Z]+);/g, (full, name) => {
      const lower = name.toLowerCase();
      return lower in NAMED_HTML_ENTITIES ? NAMED_HTML_ENTITIES[lower] : full;
    });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Collects any raw Atlassian accountId / user tokens from strings so they can be
 * batch-resolved to real display names if Jira left raw wiki markup unexpanded.
 */
function collectUnresolvedAccountIds(
  input: string | undefined | null,
  knownMap: Map<string, string>,
  targetSet: Set<string>
): void {
  if (!input) return;

  const patterns = [
    /\[~accountid:([^\]]+)\]/gi,
    /\[~([a-zA-Z0-9:_-]{6,})\]/g,
    /\{\s*user(?:\s*id)?\s*:\s*([a-zA-Z0-9:_-]{5,})\s*\}/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(input)) !== null) {
      const id = match[1]?.trim();
      if (id && !knownMap.has(id)) {
        targetSet.add(id);
      }
    }
  }
}

/**
 * Replaces raw `[~accountid:...]`, `[~...]`, and `{user ID: ...}` tokens with
 * `@DisplayName` (when resolved) instead of exposing internal user IDs.
 */
function replaceAccountIdTokens(
  input: string,
  userMap: Map<string, string>,
  asHtmlMention = false
): string {
  if (!input) return input;

  const formatMention = (rawId: string): string => {
    const cleanId = rawId.trim();
    const resolved = userMap.get(cleanId);
    const label = resolved ? `@${resolved}` : "User";
    return asHtmlMention
      ? `<span class="jira-mention">${escapeHtml(label)}</span>`
      : label;
  };

  return input
    .replace(/\[~accountid:([^\]]+)\]/gi, (_m, id: string) =>
      formatMention(id)
    )
    .replace(/\[~([a-zA-Z0-9:_-]{6,})\]/g, (_m, id: string) =>
      formatMention(id)
    )
    .replace(
      /\{\s*user(?:\s*id)?\s*:\s*([a-zA-Z0-9:_-]{5,})\s*\}/gi,
      (_m, id: string) => formatMention(id)
    );
}

/**
 * Strips Jira v2 Wiki Markup macros (`{color:#333}`, `{panel}`, `{noformat}`,
 * `{code}`, `{quote}`, `!image.png|thumbnail!`, `[Label|url]`, etc.) from plain text.
 */
function cleanJiraWikiMarkupText(
  raw: string,
  userMap: Map<string, string>
): string {
  if (!raw) return "";

  let text = replaceAccountIdTokens(raw, userMap, false);

  text = text
    // Strip {color:#333}, {color}, {bgColor:...}, {coloe:...}
    .replace(/\{(?:color|coloe|bgcolor)(?::[^}\r\n]*)?\}/gi, "")
    // Convert {status:...|title=Approved|...} lozenge macro
    .replace(
      /\{status:[^}\r\n]*title=([^|}\r\n]+)[^}\r\n]*\}/gi,
      "[$1]"
    )
    // Convert {panel:title=Header|...} to readable header line, strip closing/bare {panel}
    .replace(
      /\{panel:(?:[^}\r\n]*\|)?title=([^|}\r\n]+)(?:\|[^}\r\n]*)?\}/gi,
      "\n$1:\n"
    )
    .replace(/\{panel(?::[^}\r\n]*)?\}/gi, "\n")
    // Strip {code}, {code:java}, {noformat}, {quote}, {anchor:...}, {adf}
    .replace(/\{(?:code|noformat|quote|anchor|adf)(?::[^}\r\n]*)?\}/gi, "\n")
    .replace(/\{\/adf\}/gi, "\n")
    // Strip inline wiki attachment tags like !screenshot.png|width=600,height=400!
    .replace(/!([^!\s|\r\n]+\.[a-zA-Z0-9]{2,5})(?:\|[^!\r\n]*)?!/g, "")
    // Convert wiki links [Label|https://...] and [mailto:...]
    .replace(
      /\[([^\]|\r\n]+)\|(https?:\/\/[^\]\r\n]+)\]/g,
      (_m, label: string, url: string) =>
        label.trim() === url.trim() ? url.trim() : `${label.trim()} (${url.trim()})`
    )
    .replace(
      /\[([^\]|\r\n]+)\|mailto:([^\]\r\n]+)\]/gi,
      "$1 ($2)"
    )
    .replace(/\[mailto:([^\]\r\n]+)\]/gi, "$1")
    .replace(/\[(https?:\/\/[^\]\r\n]+)\]/g, "$1")
    // Headings h1. - h6. and bq.
    .replace(/^[ \t]*h[1-6]\.[ \t]+/gm, "")
    .replace(/^[ \t]*bq\.[ \t]+/gm, "“")
    // Wiki bullets (* item, ** item)
    .replace(/^[ \t]*\*{1,4}[ \t]+/gm, "• ")
    // Bold *label*, monospace {{code}}, forced line break \\
    .replace(/\*([^*\r\n]+)\*/g, "$1")
    .replace(/\{\{([^}\r\n]+)\}\}/g, "$1")
    .replace(/\\\\/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

/**
 * Converts raw Jira Wiki Markup into basic semantic HTML prior to strict sanitization.
 */
function wikiMarkupToHtml(
  rawWiki: string,
  userMap: Map<string, string>
): string {
  if (!rawWiki) return "";

  // First escape raw HTML characters so untrusted wiki text cannot inject tags
  let html = escapeHtml(rawWiki);

  // Resolve user mentions into mention spans
  html = replaceAccountIdTokens(html, userMap, true);

  // Handle code/noformat blocks
  html = html.replace(
    /\{(?:code|noformat)(?::[^}\r\n]*)?\}([\s\S]*?)\{(?:code|noformat)\}/gi,
    (_m, code: string) => `<pre><code>${code.trim()}</code></pre>`
  );

  // Handle quote blocks
  html = html.replace(
    /\{quote\}([\s\S]*?)\{quote\}/gi,
    (_m, body: string) => `<blockquote>${body.trim()}</blockquote>`
  );

  // Handle panels
  html = html.replace(
    /\{panel:(?:[^}\r\n]*\|)?title=([^|}\r\n]+)(?:\|[^}\r\n]*)?\}([\s\S]*?)\{panel\}/gi,
    (_m, title: string, body: string) =>
      `<blockquote><strong>${title.trim()}</strong><br />${body.trim()}</blockquote>`
  );
  html = html.replace(
    /\{panel(?::[^}\r\n]*)?\}([\s\S]*?)\{panel\}/gi,
    (_m, body: string) => `<blockquote>${body.trim()}</blockquote>`
  );

  // Strip remaining {color:...}, {panel}, {code}, {noformat}, {quote}, {adf} tags
  html = html
    .replace(/\{(?:color|coloe|bgcolor)(?::[^}\r\n]*)?\}/gi, "")
    .replace(
      /\{status:[^}\r\n]*title=([^|}\r\n]+)[^}\r\n]*\}/gi,
      "<strong>[$1]</strong>"
    )
    .replace(/\{(?:panel|code|noformat|quote|anchor|adf)(?::[^}\r\n]*)?\}/gi, "")
    .replace(/\{\/adf\}/gi, "")
    // Strip !image.png|thumbnail! tags (attachments are shown in the Attachments gallery)
    .replace(/!([^!\s|\r\n]+\.[a-zA-Z0-9]{2,5})(?:\|[^!\r\n]*)?!/g, "");

  // Links: [Label|https://...] and [https://...] and [mailto:...]
  html = html
    .replace(
      /\[([^\]|\r\n]+)\|((?:https?:\/\/|mailto:)[^\]\r\n]+)\]/gi,
      '<a href="$2">$1</a>'
    )
    .replace(
      /\[((?:https?:\/\/|mailto:)[^\]\r\n]+)\]/gi,
      '<a href="$1">$1</a>'
    );

  // Headings, blockquotes, lists, bold, monospace
  html = html
    .replace(/^[ \t]*h([1-6])\.[ \t]+(.+)$/gm, "<h$1>$2</h$1>")
    .replace(/^[ \t]*bq\.[ \t]+(.+)$/gm, "<blockquote>$1</blockquote>")
    .replace(/^[ \t]*\*{1,4}[ \t]+(.+)$/gm, "• $1")
    .replace(/\*([^*\r\n]+)\*/g, "<strong>$1</strong>")
    .replace(/\{\{([^}\r\n]+)\}\}/g, "<code>$1</code>")
    .replace(/\\\\/g, "<br />")
    .replace(/\r?\n/g, "<br />");

  return html;
}

const ALLOWED_SIMPLE_TAGS = new Set([
  "p",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

/**
 * Strictly sanitizes Jira rendered HTML using a zero-attribute tag reconstructor:
 * - Converts Jira `<a class="user-hover">` user links into `@DisplayName` pills.
 * - Strips residual `{color:#333}` / `[~accountid:...]` wiki macros from text nodes.
 * - Rewrites Jira attachment `<img>` tags to the authenticated portal proxy URL.
 * - Strips all `<script>`, `<style>`, inline colors/fonts, event handlers, and unsafe URLs.
 */
function sanitizeJiraHtml(
  rawHtml: string,
  ticketKey: string,
  validAttachmentIds: Set<string>,
  userMap: Map<string, string>
): string {
  if (!rawHtml) return "";

  let pre = rawHtml;
  let previous: string;
  do {
    previous = pre;
    pre = pre
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "");
  } while (pre !== previous);

  // Convert Jira rendered user-hover mention anchors into mention tokens before tokenizing
  pre = pre.replace(
    /<a\b[^>]*class=["'][^"']*user-hover[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi,
    (fullTag, innerHtml: string) => {
      let strippedInner = innerHtml;
      let prevInner: string;
      do {
        prevInner = strippedInner;
        strippedInner = strippedInner.replace(/<[^>]+>/g, "");
      } while (strippedInner !== prevInner);
      const innerText = decodeHtmlEntities(
        strippedInner.replace(/[<>]/g, "")
      ).trim();
      const relMatch =
        fullTag.match(/\brel=["']([^"']+)["']/i) ||
        fullTag.match(/\bdata-account-id=["']([^"']+)["']/i);
      const relId = relMatch?.[1]?.trim() || "";

      let display = innerText;
      if (
        (!display || display === relId || /^[0-9a-f:-]{10,}$/i.test(display)) &&
        relId &&
        userMap.has(relId)
      ) {
        display = userMap.get(relId)!;
      }
      if (!display) {
        display = "User";
      }
      const cleanName = display.startsWith("@") ? display : `@${display}`;
      return `<span class="jira-mention">${escapeHtml(cleanName)}</span>`;
    }
  );

  const encodedTicketKey = encodeURIComponent(ticketKey);
  const tagRegex = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z0-9]+)((?:\s+[^>]*?)?)(\/?)>/g;

  const out: string[] = [];
  let lastIndex = 0;
  const anchorOpenStack: boolean[] = [];
  const spanOpenStack: boolean[] = [];

  const cleanTextNode = (segment: string): string => {
    if (!segment) return "";
    const decoded = decodeHtmlEntities(segment);
    // Resolve any raw accountId mentions & strip any residual {color:...} wiki macros
    const withUsers = replaceAccountIdTokens(decoded, userMap, false);
    const stripped = withUsers
      .replace(/\{(?:color|coloe|bgcolor)(?::[^}\r\n]*)?\}/gi, "")
      .replace(/\{(?:panel|code|noformat|quote|anchor|adf)(?::[^}\r\n]*)?\}/gi, "")
      .replace(/\{\/adf\}/gi, "")
      .replace(/!([^!\s|\r\n]+\.[a-zA-Z0-9]{2,5})(?:\|[^!\r\n]*)?!/g, "");
    return escapeHtml(stripped);
  };

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(pre)) !== null) {
    if (match.index > lastIndex) {
      out.push(cleanTextNode(pre.slice(lastIndex, match.index)));
    }
    lastIndex = tagRegex.lastIndex;

    const full = match[0];
    if (full.startsWith("<!--")) continue;

    const isClosing = match[1] === "/";
    const tag = (match[2] || "").toLowerCase();
    const attrs = match[3] || "";

    if (tag === "br") {
      if (!isClosing) out.push("<br />");
      continue;
    }

    if (tag === "hr") {
      if (!isClosing) out.push("<hr />");
      continue;
    }

    if (tag === "div") {
      // Turn div boundaries into line breaks/paragraphs without preserving noisy classes/styles
      out.push(isClosing ? "</p>" : "<p>");
      continue;
    }

    if (tag === "span") {
      if (!isClosing) {
        const isMention = /\bclass=["']jira-mention["']/i.test(attrs);
        spanOpenStack.push(isMention);
        if (isMention) {
          out.push('<span class="jira-mention">');
        }
      } else {
        const wasMention = spanOpenStack.pop();
        if (wasMention) {
          out.push("</span>");
        }
      }
      continue;
    }

    if (tag === "a") {
      if (!isClosing) {
        const hrefMatch =
          attrs.match(/\bhref\s*=\s*"([^"]+)"/i) ||
          attrs.match(/\bhref\s*=\s*'([^']+)'/i);
        const rawHref = hrefMatch
          ? decodeHtmlEntities(hrefMatch[1]).trim()
          : "";
        const isSafeUrl = /^(?:https?:\/\/|mailto:)/i.test(rawHref);
        anchorOpenStack.push(isSafeUrl);
        if (isSafeUrl) {
          out.push(
            `<a href="${escapeHtml(
              rawHref
            )}" target="_blank" rel="noopener noreferrer">`
          );
        }
      } else {
        const wasEmitted = anchorOpenStack.pop();
        if (wasEmitted) {
          out.push("</a>");
        }
      }
      continue;
    }

    if (tag === "img") {
      if (!isClosing) {
        const srcMatch =
          attrs.match(/\bsrc\s*=\s*"([^"]+)"/i) ||
          attrs.match(/\bsrc\s*=\s*'([^']+)'/i);
        const rawSrc = srcMatch ? decodeHtmlEntities(srcMatch[1]) : "";
        const attId = extractAttachmentIdFromUrl(rawSrc);
        if (attId && validAttachmentIds.has(attId)) {
          const proxyUrl = `/api/jsm/tickets/${encodedTicketKey}/attachment/${encodeURIComponent(
            attId
          )}`;
          out.push(
            `<a href="${proxyUrl}" target="_blank" rel="noopener noreferrer"><img src="${proxyUrl}" alt="Attachment" loading="lazy" /></a>`
          );
        }
      }
      continue;
    }

    if (ALLOWED_SIMPLE_TAGS.has(tag)) {
      out.push(isClosing ? `</${tag}>` : `<${tag}>`);
    }
  }

  if (lastIndex < pre.length) {
    out.push(cleanTextNode(pre.slice(lastIndex)));
  }

  while (spanOpenStack.length > 0) {
    if (spanOpenStack.pop()) out.push("</span>");
  }
  while (anchorOpenStack.length > 0) {
    if (anchorOpenStack.pop()) out.push("</a>");
  }

  return out
    .join("")
    .replace(/<p>\s*<\/p>/g, "")
    .replace(/(?:<br \/>\s*){3,}/g, "<br /><br />")
    .trim();
}

function htmlToPlainText(
  html: string,
  userMap: Map<string, string>
): string {
  if (!html) return "";

  let cleaned = html;
  let previous: string;
  do {
    previous = cleaned;
    cleaned = cleaned
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "");
  } while (cleaned !== previous);

  let textWithBreaks = cleaned
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|blockquote|pre|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<t[dh][^>]*>/gi, " ");

  do {
    previous = textWithBreaks;
    textWithBreaks = textWithBreaks.replace(/<[^>]+>/g, "");
  } while (textWithBreaks !== previous);

  textWithBreaks = textWithBreaks.replace(/[<>]/g, "");

  const decoded = decodeHtmlEntities(textWithBreaks);
  return cleanJiraWikiMarkupText(decoded, userMap);
}

function adfToPlainText(node: unknown, userMap: Map<string, string>): string {
  if (!node) return "";
  if (typeof node === "string") return cleanJiraWikiMarkupText(node, userMap);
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
    const id = String(obj.attrs?.id || "").trim();
    const textAttr = String(obj.attrs?.text || "").trim();
    if (textAttr && textAttr !== id) {
      return textAttr.startsWith("@") ? textAttr : `@${textAttr}`;
    }
    if (id && userMap.has(id)) {
      return `@${userMap.get(id)}`;
    }
    return textAttr || "@User";
  }
  if (obj.type === "inlineCard" || obj.type === "blockCard") {
    return String(obj.attrs?.url || "");
  }

  const children = Array.isArray(obj.content) ? obj.content : [];

  if (obj.type === "bulletList") {
    return (
      children
        .map((item) => `• ${adfToPlainText(item, userMap).trim()}`)
        .filter((line) => line !== "•")
        .join("\n") + "\n\n"
    );
  }

  if (obj.type === "orderedList") {
    return (
      children
        .map(
          (item, idx) => `${idx + 1}. ${adfToPlainText(item, userMap).trim()}`
        )
        .join("\n") + "\n\n"
    );
  }

  if (obj.type === "listItem") {
    return children
      .map((c) => adfToPlainText(c, userMap))
      .join("")
      .trim();
  }

  if (obj.type === "codeBlock") {
    const code = children.map((c) => adfToPlainText(c, userMap)).join("");
    return code ? `${code}\n\n` : "";
  }

  if (obj.type === "tableRow") {
    return (
      children
        .map((cell) =>
          adfToPlainText(cell, userMap).replace(/\n+/g, " ").trim()
        )
        .join(" | ") + "\n"
    );
  }

  if (
    obj.type === "paragraph" ||
    obj.type === "heading" ||
    obj.type === "blockquote" ||
    obj.type === "panel"
  ) {
    const inner = children
      .map((c) => adfToPlainText(c, userMap))
      .join("")
      .trim();
    return inner ? `${inner}\n\n` : "";
  }

  const rawJoined = children
    .map((c) => adfToPlainText(c, userMap))
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return cleanJiraWikiMarkupText(rawJoined, userMap);
}

function adfToHtml(node: unknown, userMap: Map<string, string>): string {
  if (!node) return "";
  if (typeof node === "string") {
    return wikiMarkupToHtml(node, userMap);
  }
  if (typeof node !== "object") return escapeHtml(String(node));

  const obj = node as {
    type?: string;
    text?: string;
    marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
    attrs?: Record<string, unknown>;
    content?: unknown[];
  };

  if (obj.type === "text") {
    let textHtml = wikiMarkupToHtml(obj.text || "", userMap);
    for (const mark of obj.marks || []) {
      if (mark.type === "strong") textHtml = `<strong>${textHtml}</strong>`;
      else if (mark.type === "em") textHtml = `<em>${textHtml}</em>`;
      else if (mark.type === "code") textHtml = `<code>${textHtml}</code>`;
      else if (mark.type === "underline") textHtml = `<u>${textHtml}</u>`;
      else if (mark.type === "strike") textHtml = `<s>${textHtml}</s>`;
      else if (mark.type === "link" && typeof mark.attrs?.href === "string") {
        textHtml = `<a href="${escapeHtml(mark.attrs.href)}">${textHtml}</a>`;
      }
    }
    return textHtml;
  }

  if (obj.type === "hardBreak") return "<br />";

  if (obj.type === "mention") {
    const id = String(obj.attrs?.id || "").trim();
    const textAttr = String(obj.attrs?.text || "").trim();
    let label = textAttr;
    if ((!label || label === id) && id && userMap.has(id)) {
      label = `@${userMap.get(id)}`;
    }
    if (!label) label = "@User";
    if (!label.startsWith("@")) label = `@${label}`;
    return `<span class="jira-mention">${escapeHtml(label)}</span>`;
  }

  if (obj.type === "inlineCard" || obj.type === "blockCard") {
    const url = String(obj.attrs?.url || "").trim();
    return url ? `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>` : "";
  }

  const childrenHtml = (Array.isArray(obj.content) ? obj.content : [])
    .map((child) => adfToHtml(child, userMap))
    .join("");

  switch (obj.type) {
    case "paragraph":
      return `<p>${childrenHtml}</p>`;
    case "heading": {
      const lvl = Math.min(Math.max(Number(obj.attrs?.level) || 3, 1), 6);
      return `<h${lvl}>${childrenHtml}</h${lvl}>`;
    }
    case "bulletList":
      return `<ul>${childrenHtml}</ul>`;
    case "orderedList":
      return `<ol>${childrenHtml}</ol>`;
    case "listItem":
      return `<li>${childrenHtml}</li>`;
    case "blockquote":
    case "panel":
      return `<blockquote>${childrenHtml}</blockquote>`;
    case "codeBlock":
      return `<pre><code>${childrenHtml}</code></pre>`;
    case "rule":
      return "<hr />";
    case "table":
      return `<table><tbody>${childrenHtml}</tbody></table>`;
    case "tableRow":
      return `<tr>${childrenHtml}</tr>`;
    case "tableHeader":
      return `<th>${childrenHtml}</th>`;
    case "tableCell":
      return `<td>${childrenHtml}</td>`;
    default:
      return childrenHtml;
  }
}

/**
 * Formats JSM `requestFieldValues` items, preferring Jira's rendered HTML
 * (`renderedValue.html`) over raw v2 wiki markup strings (`{color:#333}`, `[~accountid:...]`).
 */
function formatRequestFieldValue(
  value: unknown,
  renderedHtml: string | undefined,
  userMap: Map<string, string>
): string {
  // 1. Prefer Jira's rendered HTML when present so wiki markup and user IDs are already resolved
  if (renderedHtml && renderedHtml.trim()) {
    const fromRendered = htmlToPlainText(renderedHtml, userMap);
    if (fromRendered) {
      return fromRendered;
    }
  }

  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return cleanJiraWikiMarkupText(value, userMap);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => formatRequestFieldValue(item, undefined, userMap))
      .filter(Boolean);
    return parts.join(", ");
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (rec.type === "doc") {
      return adfToPlainText(rec, userMap);
    }
    if ("child" in rec && rec.child && typeof rec.child === "object") {
      const parentStr = String(
        rec.value || rec.label || rec.name || ""
      ).trim();
      const childStr = formatRequestFieldValue(rec.child, undefined, userMap);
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
        return cleanJiraWikiMarkupText(rec[key] as string, userMap);
      }
    }
    if (typeof rec.accountId === "string" && rec.accountId.trim()) {
      return userMap.get(rec.accountId.trim()) || "Assigned User";
    }
  }
  return "";
}

function extractAttachmentIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match =
    url.match(/\/attachment\/(?:content|thumbnail)\/(\d+)/) ||
    url.match(/\/secure\/(?:attachment|thumbnail)\/(\d+)\//) ||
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
  existingLabels: Set<string>,
  userMap: Map<string, string>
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
            users?: Array<string | { id?: string; displayName?: string }>;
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
        formatted = cleanJiraWikiMarkupText(ans.text.trim(), userMap);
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
          .map((u) => {
            if (typeof u === "string") {
              return userMap.get(u) || u;
            }
            return u.displayName || (u.id ? userMap.get(u.id) : "") || "";
          })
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

    // Fetch JSM request details, Jira issue fields (with renderedFields HTML), status history, comments (with renderedBody HTML), and ProForma answers in parallel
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
        `${authCtx.baseUrl}/rest/api/3/issue/${encodedKey}?fields=summary,description,issuetype,created,updated,status,reporter,priority,assignee,project,attachment,organizations,resolution,customfield_10010,customfield_10002&expand=renderedFields`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/status`,
        { headers: commonHeaders, cache: "no-store" }
      ),
      fetch(
        `${authCtx.baseUrl}/rest/servicedeskapi/request/${encodedKey}/comment?public=true&expand=attachment,renderedBody`,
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
    let renderedFields: Record<string, unknown> = {};
    let issueIdFromCore: string | undefined;
    if (issueSettled.status === "fulfilled" && issueSettled.value.ok) {
      const issueData = (await issueSettled.value.json()) as {
        id?: string;
        fields?: JiraIssueFields;
        renderedFields?: Record<string, unknown>;
      };
      issueIdFromCore = issueData.id;
      if (issueData.fields) {
        issueFields = issueData.fields;
      }
      if (issueData.renderedFields) {
        renderedFields = issueData.renderedFields;
      }
    }

    if (!jsmData && !issueIdFromCore) {
      return NextResponse.json(
        { error: `Ticket ${ticketKey} could not be found.` },
        { status: 404 }
      );
    }

    let commentsData: JsmCommentsResponse | null = null;
    if (commentsSettled.status === "fulfilled" && commentsSettled.value.ok) {
      commentsData =
        (await commentsSettled.value.json()) as JsmCommentsResponse;
    }

    // Build known accountId -> displayName map from already-loaded users on this ticket
    const userDisplayNameById = new Map<string, string>();
    const registerKnownUser = (u?: {
      accountId?: string;
      displayName?: string;
    }) => {
      if (u?.accountId && u?.displayName) {
        userDisplayNameById.set(u.accountId.trim(), u.displayName.trim());
      }
    };

    registerKnownUser(issueFields.reporter);
    registerKnownUser(jsmData?.reporter);
    registerKnownUser(issueFields.assignee);
    (jsmData?.participants?.values || []).forEach(registerKnownUser);
    (issueFields.customfield_10002 || []).forEach(registerKnownUser);
    (issueFields.attachment || []).forEach((a) => registerKnownUser(a.author));
    (commentsData?.values || []).forEach((c) => registerKnownUser(c.author));

    // Scan description, custom fields, and comments for any unresolved `[~accountid:...]` or `{user ID: ...}` tokens
    const unresolvedAccountIds = new Set<string>();
    if (typeof renderedFields.description === "string") {
      collectUnresolvedAccountIds(
        renderedFields.description,
        userDisplayNameById,
        unresolvedAccountIds
      );
    }
    for (const rf of jsmData?.requestFieldValues || []) {
      if (typeof rf.value === "string") {
        collectUnresolvedAccountIds(
          rf.value,
          userDisplayNameById,
          unresolvedAccountIds
        );
      } else if (
        rf.value &&
        typeof rf.value === "object" &&
        "accountId" in (rf.value as Record<string, unknown>)
      ) {
        const aid = String(
          (rf.value as Record<string, unknown>).accountId || ""
        ).trim();
        const dname = String(
          (rf.value as Record<string, unknown>).displayName || ""
        ).trim();
        if (aid && dname) {
          userDisplayNameById.set(aid, dname);
        } else if (aid && !userDisplayNameById.has(aid)) {
          unresolvedAccountIds.add(aid);
        }
      }
      collectUnresolvedAccountIds(
        rf.renderedValue?.html,
        userDisplayNameById,
        unresolvedAccountIds
      );
    }
    for (const c of commentsData?.values || []) {
      if (typeof c.body === "string") {
        collectUnresolvedAccountIds(
          c.body,
          userDisplayNameById,
          unresolvedAccountIds
        );
      }
      collectUnresolvedAccountIds(
        c.renderedBody?.html,
        userDisplayNameById,
        unresolvedAccountIds
      );
    }

    // Batch-resolve any remaining unknown Atlassian accountIds to real display names
    if (unresolvedAccountIds.size > 0) {
      const idsToLookup = Array.from(unresolvedAccountIds).slice(0, 40);
      const bulkQs = idsToLookup
        .map((id) => `accountId=${encodeURIComponent(id)}`)
        .join("&");

      try {
        const bulkRes = await fetch(
          `${authCtx.baseUrl}/rest/api/3/user/bulk?${bulkQs}&maxResults=50`,
          { headers: commonHeaders, cache: "no-store" }
        );
        if (bulkRes.ok) {
          const bulkJson = (await bulkRes.json()) as {
            values?: Array<{ accountId?: string; displayName?: string }>;
          };
          for (const u of bulkJson.values || []) {
            if (u.accountId && u.displayName) {
              userDisplayNameById.set(u.accountId.trim(), u.displayName.trim());
            }
          }
        } else {
          // Individual lookup fallback for up to 5 IDs if bulk rejected a non-standard token
          await Promise.allSettled(
            idsToLookup.slice(0, 5).map(async (id) => {
              const singleRes = await fetch(
                `${authCtx.baseUrl}/rest/api/3/user?accountId=${encodeURIComponent(
                  id
                )}`,
                { headers: commonHeaders, cache: "no-store" }
              );
              if (singleRes.ok) {
                const u = (await singleRes.json()) as {
                  accountId?: string;
                  displayName?: string;
                };
                if (u.accountId && u.displayName) {
                  userDisplayNameById.set(
                    u.accountId.trim(),
                    u.displayName.trim()
                  );
                }
              }
            })
          );
        }
      } catch {
        // Proceed gracefully if user lookup is restricted
      }
    }

    // Build Attachments Map & Array first so inline HTML images can validate attachment IDs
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

    const validAttachmentIds = new Set(attachmentById.keys());

    // Resolve Summary
    let summary = issueFields.summary || "";
    if (!summary && Array.isArray(jsmData?.requestFieldValues)) {
      const summaryField = jsmData.requestFieldValues.find(
        (f) => f.fieldId === "summary"
      );
      if (summaryField) {
        summary = formatRequestFieldValue(
          summaryField.value,
          summaryField.renderedValue?.html,
          userDisplayNameById
        );
      }
    }
    if (!summary) {
      summary = `Request ${ticketKey}`;
    }

    // Resolve Original Description (preferring Jira rendered HTML / ADF over raw v2 wiki markup) & Submitted Form Fields
    let jsmDescField: JsmRequestFieldRaw | undefined;
    const requestFields: TicketFieldValue[] = [];
    const seenFieldLabels = new Set<string>();

    if (Array.isArray(jsmData?.requestFieldValues)) {
      for (const rf of jsmData.requestFieldValues) {
        const fid = (rf.fieldId || "").trim();
        if (fid === "summary" || fid === "attachment") continue;

        if (fid === "description") {
          jsmDescField = rf;
          continue;
        }

        const formatted = formatRequestFieldValue(
          rf.value,
          rf.renderedValue?.html,
          userDisplayNameById
        );
        if (!formatted) continue;

        const label = (rf.label || fid || "Field").trim();
        seenFieldLabels.add(label.toLowerCase());
        requestFields.push({
          fieldId: fid || label,
          label,
          value: formatted,
        });
      }
    }

    let rawDescriptionHtml = "";
    if (
      typeof renderedFields.description === "string" &&
      renderedFields.description.trim()
    ) {
      rawDescriptionHtml = renderedFields.description;
    } else if (jsmDescField?.renderedValue?.html?.trim()) {
      rawDescriptionHtml = jsmDescField.renderedValue.html;
    } else if (issueFields.description) {
      rawDescriptionHtml = adfToHtml(
        issueFields.description,
        userDisplayNameById
      );
    } else if (jsmDescField?.value !== undefined && jsmDescField?.value !== null) {
      rawDescriptionHtml =
        typeof jsmDescField.value === "string"
          ? wikiMarkupToHtml(jsmDescField.value, userDisplayNameById)
          : adfToHtml(jsmDescField.value, userDisplayNameById);
    }

    const descriptionHtml = rawDescriptionHtml
      ? sanitizeJiraHtml(
          rawDescriptionHtml,
          ticketKey,
          validAttachmentIds,
          userDisplayNameById
        )
      : "";
    const description = descriptionHtml
      ? htmlToPlainText(descriptionHtml, userDisplayNameById)
      : "";

    // Append ProForma form answers if present on the issue
    if (proformaSettled.status === "fulfilled" && proformaSettled.value.ok) {
      try {
        const propJson = (await proformaSettled.value.json()) as {
          value?: unknown;
        };
        const proformaItems = extractProformaFields(
          propJson.value,
          seenFieldLabels,
          userDisplayNameById
        );
        requestFields.push(...proformaItems);
      } catch {
        // Ignore optional ProForma parse errors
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

    // Public Comments (using renderedBody HTML + wiki-markup cleanup + per-comment attachments)
    let comments: TicketCommentItem[] = [];
    if (commentsData) {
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
            validAttachmentIds.add(attId);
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

        const rawCommentHtml = c.renderedBody?.html?.trim()
          ? c.renderedBody.html
          : typeof c.body === "string"
          ? wikiMarkupToHtml(c.body, userDisplayNameById)
          : adfToHtml(c.body, userDisplayNameById);

        const safeBodyHtml = sanitizeJiraHtml(
          rawCommentHtml,
          ticketKey,
          validAttachmentIds,
          userDisplayNameById
        );
        const cleanBodyText = htmlToPlainText(
          safeBodyHtml,
          userDisplayNameById
        );

        return {
          id: String(c.id || Math.random()),
          author: {
            displayName: c.author?.displayName || "Support Specialist",
            emailAddress: c.author?.emailAddress,
            avatarUrl: c.author?.avatarUrls?.["48x48"],
            isAgent: !isCurrentUser,
          },
          body: cleanBodyText,
          bodyHtml: safeBodyHtml || undefined,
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

    // Resolve accurate Request Type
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
      descriptionHtml: descriptionHtml || null,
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
