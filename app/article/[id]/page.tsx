"use client";

import React, {
  useEffect,
  useState,
  useMemo,
  useCallback,
  useRef,
  Suspense,
} from "react";
import { createPortal } from "react-dom";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { toast } from "sonner";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import {
  BookOpen,
  AlertCircle,
  Calendar,
  Clock,
  User,
  Share2,
  Check,
  ChevronRight,
  MessageSquare,
  Compass,
  X,
  ChevronDown,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Maximize2,
  ExternalLink,
  Search,
  FileText,
  ArrowRight,
  Lock,
  ShieldAlert,
  Layers,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useJsmSpaces } from "@/hooks/useJsmSpaces";
import { useKnowledgeBase } from "@/hooks/useKnowledgeBase";
import { RequestTypeWithGroup } from "@/types/jsm";
import {
  ExcelSheetViewer,
  type ExcelSheetViewerProps,
} from "@/components/article/ExcelSheetViewer";

interface ArticleData {
  title: string;
  htmlContent: string;
  mappedRequestTypeId?: string | null;
  baseUrl?: string;
  lastModified?: string | null;
  author?: string | null;
  spaceName?: string | null;
  spaceKey?: string | null;
}

interface TocItem {
  id: string;
  text: string;
  level: number;
  indent: 0 | 1 | 2;
}

interface ExcelEmbedDescriptor {
  slotId: string;
  props: ExcelSheetViewerProps;
}

interface MountedExcelTarget {
  slotId: string;
  element: HTMLElement;
  props: ExcelSheetViewerProps;
}

const MemoizedArticleHtml = React.memo(function MemoizedArticleHtml({
  html,
  containerRef,
}: {
  html: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={containerRef}
      className="kb-article-content overflow-x-auto text-slate-800 leading-relaxed text-base"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

const NON_IMAGE_ATTACHMENT_EXT =
  /\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|rar|7z|tar|gz|txt|rtf|msg|eml|mp4|mov|avi|mp3|wav)$/i;

const EXPAND_CHEVRON_SVG = `<svg class="kb-expand-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

const COPY_CODE_BTN_INNER_HTML = `<svg class="kb-icon-copy" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg><svg class="kb-icon-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span class="kb-copy-label">Copy</span>`;

const HEADING_ANCHOR_INNER_HTML = `<svg class="kb-icon-link" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><svg class="kb-icon-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

function isProxyUrlLikelyImage(urlOrProxyHref: string): boolean {
  try {
    const outer = new URL(urlOrProxyHref, "https://portal.local");
    const target = outer.searchParams.get("url") || urlOrProxyHref;
    const targetPath = decodeURIComponent(
      new URL(target, "https://portal.local").pathname,
    );
    return !NON_IMAGE_ATTACHMENT_EXT.test(targetPath);
  } catch {
    const clean = urlOrProxyHref.split(/[?#]/)[0];
    return !NON_IMAGE_ATTACHMENT_EXT.test(clean);
  }
}

function calculateReadingTime(html: string): number {
  if (!html) return 1;
  const text = html.replace(/<[^>]+>/g, " ");
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

function formatDate(dateString?: string | null): string | null {
  if (!dateString) return null;
  try {
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return null;
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return null;
  }
}

function collapseIntraWordPunctuation(text: string): string {
  return text
    .split(/\s+/)
    .map((token) => token.replace(/[-|/_.'’]+/g, ""))
    .filter(Boolean)
    .join(" ");
}

function filterRequestTypesForSearch(
  rawQuery: string,
  allItems: RequestTypeWithGroup[],
): RequestTypeWithGroup[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const terms = query
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (terms.length === 0) return [];

  const compactQuery = collapseIntraWordPunctuation(query);
  const scored: { item: RequestTypeWithGroup; score: number }[] = [];

  for (const rt of allItems) {
    const nameLower = rt.name.toLowerCase();
    const nameCompact = collapseIntraWordPunctuation(nameLower);
    const descLower = (rt.description || "").toLowerCase();
    const groupLower = (rt.group || "").toLowerCase();
    const spaceLower = `${rt.spaceName || ""} ${rt.spaceKey || ""}`.toLowerCase();
    const fullText = `${nameLower} ${descLower} ${groupLower} ${spaceLower}`;
    const compactFullText = collapseIntraWordPunctuation(fullText);

    const matchesAll = terms.every(
      (term) => fullText.includes(term) || compactFullText.includes(term),
    );
    if (!matchesAll) continue;

    let score = 0;
    if (nameLower === query || nameCompact === compactQuery) score += 100;
    else if (nameLower.startsWith(query) || nameCompact.startsWith(compactQuery))
      score += 60;
    else if (nameLower.includes(query) || nameCompact.includes(compactQuery))
      score += 40;

    if (terms.every((t) => nameLower.includes(t) || nameCompact.includes(t))) {
      score += 30;
    }

    scored.push({ item: rt, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((entry) => entry.item);
}

function createCopyCodeButton(doc: Document): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "kb-copy-code-btn";
  btn.setAttribute("data-copy-code", "true");
  btn.setAttribute("aria-label", "Copy code to clipboard");
  btn.setAttribute("title", "Copy code");
  btn.innerHTML = COPY_CODE_BTN_INNER_HTML;
  return btn;
}

function processHtmlAndExtractToc(rawHtml: string): {
  processedHtml: string;
  toc: TocItem[];
  excelEmbeds: ExcelEmbedDescriptor[];
} {
  if (!rawHtml) return { processedHtml: "", toc: [], excelEmbeds: [] };
  if (typeof window === "undefined") {
    return { processedHtml: rawHtml, toc: [], excelEmbeds: [] };
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, "text/html");

    // 1. Wrap standalone tables in a responsive scrolling container & preserve pasted Excel cell highlight colors
    const tables = doc.querySelectorAll(
      "table:not(.syntaxhighlighterTable), .confluenceTable",
    );
    tables.forEach((table) => {
      const parent = table.parentElement;
      if (
        !parent?.classList.contains("table-wrap") &&
        !parent?.classList.contains("confluenceTableWrapper")
      ) {
        const wrapper = doc.createElement("div");
        wrapper.className = "table-wrap";
        table.parentNode?.insertBefore(wrapper, table);
        wrapper.appendChild(table);
      }
    });

    const shadedCells = doc.querySelectorAll<HTMLElement>(
      "td[data-highlight-colour], th[data-highlight-colour]",
    );
    shadedCells.forEach((cell) => {
      const bg = cell.getAttribute("data-highlight-colour")?.trim();
      if (bg && !cell.style.backgroundColor) {
        cell.style.backgroundColor = bg;
        cell.setAttribute("data-has-bg", "true");
      }
    });

    // 1b. Collect embedded Excel / CSV spreadsheet mount placeholders
    const excelEmbeds: ExcelEmbedDescriptor[] = [];
    const excelNodes = doc.querySelectorAll<HTMLElement>("[data-kb-excel]");
    excelNodes.forEach((node, idx) => {
      const slotId = `kb-excel-slot-${idx}`;
      node.setAttribute("data-excel-slot", slotId);

      const pageId = node.getAttribute("data-page-id") || "";
      const maxRowsRaw = node.getAttribute("data-max-rows");
      const maxColsRaw = node.getAttribute("data-max-cols");

      excelEmbeds.push({
        slotId,
        props: {
          pageId,
          attId: node.getAttribute("data-att-id") || undefined,
          filename: node.getAttribute("data-filename") || undefined,
          downloadUrl: node.getAttribute("data-url") || undefined,
          defaultSheet: node.getAttribute("data-sheet") || undefined,
          maxRows:
            maxRowsRaw && /^\d+$/.test(maxRowsRaw)
              ? parseInt(maxRowsRaw, 10)
              : undefined,
          maxCols:
            maxColsRaw && /^\d+$/.test(maxColsRaw)
              ? parseInt(maxColsRaw, 10)
              : undefined,
          pageTitle: node.getAttribute("data-page-title") || undefined,
          spaceKey: node.getAttribute("data-space-key") || undefined,
          serviceDeskId:
            node.getAttribute("data-service-desk-id") || undefined,
        },
      });
    });

    // 2. Normalize Confluence Cloud Fabric Expand blocks (div[data-node-type="expand" | "nestedExpand"])
    const fabricExpands = doc.querySelectorAll(
      'div[data-node-type="expand"], div[data-node-type="nestedExpand"]',
    );
    fabricExpands.forEach((node) => {
      if (node.classList.contains("expand-container")) return;
      const title =
        node.getAttribute("data-title")?.trim() || "Click to expand details";
      node.classList.add("expand-container");
      node.setAttribute("data-expanded", "false");

      const contentWrapper = doc.createElement("div");
      contentWrapper.className = "expand-content expand-hidden";
      while (node.firstChild) {
        contentWrapper.appendChild(node.firstChild);
      }

      const control = doc.createElement("div");
      control.className = "expand-control";
      control.setAttribute("role", "button");
      control.setAttribute("tabindex", "0");
      control.setAttribute("aria-expanded", "false");

      const labelSpan = doc.createElement("span");
      labelSpan.className = "expand-control-text";
      labelSpan.textContent = title;
      control.appendChild(labelSpan);
      control.insertAdjacentHTML("beforeend", EXPAND_CHEVRON_SVG);

      node.appendChild(control);
      node.appendChild(contentWrapper);
    });

    // 3. Decorate Legacy Confluence Expand macros (.expand-container) for interactive toggling
    const expandContainers = doc.querySelectorAll(".expand-container");
    expandContainers.forEach((container) => {
      const control = container.querySelector(".expand-control");
      const content = container.querySelector(".expand-content");
      if (!control || !content) return;

      const inlineStyle = content.getAttribute("style") || "";
      const isHidden =
        container.getAttribute("data-expanded") === "false" ||
        content.classList.contains("expand-hidden") ||
        /display\s*:\s*none/i.test(inlineStyle);

      if (/display\s*:\s*none/i.test(inlineStyle)) {
        content.setAttribute(
          "style",
          inlineStyle.replace(/display\s*:\s*none;?/gi, "").trim(),
        );
      }

      if (isHidden) {
        content.classList.add("expand-hidden");
        container.setAttribute("data-expanded", "false");
        control.setAttribute("aria-expanded", "false");
      } else {
        content.classList.remove("expand-hidden");
        container.setAttribute("data-expanded", "true");
        control.setAttribute("aria-expanded", "true");
      }

      control.setAttribute("role", "button");
      control.setAttribute("tabindex", "0");
      if (!control.querySelector(".kb-expand-chevron")) {
        control.insertAdjacentHTML("beforeend", EXPAND_CHEVRON_SVG);
      }
    });

    // 4. Inject one-click Copy buttons into Confluence code panels & standalone <pre> blocks
    const codePanels = doc.querySelectorAll(
      ".code.panel, .confluence-information-macro-code",
    );
    codePanels.forEach((panel) => {
      panel.classList.add("kb-code-wrapper");
      if (panel.querySelector("[data-copy-code]")) return;
      const header = panel.querySelector(".codeHeader, .code-header");
      const copyBtn = createCopyCodeButton(doc);
      if (header) {
        header.appendChild(copyBtn);
      } else {
        panel.appendChild(copyBtn);
      }
    });

    const standalonePres = doc.querySelectorAll("pre");
    standalonePres.forEach((pre) => {
      if (
        pre.closest(
          ".code.panel, .confluence-information-macro-code, .kb-code-wrapper",
        )
      ) {
        return;
      }
      const wrapper = doc.createElement("div");
      wrapper.className = "kb-code-wrapper";
      pre.parentNode?.insertBefore(wrapper, pre);
      wrapper.appendChild(pre);
      wrapper.appendChild(createCopyCodeButton(doc));
    });

    // 5. Extract Headings dynamically (h1-h4), normalize TOC hierarchy, and inject section # anchor buttons
    const headingElements = doc.querySelectorAll("h1, h2, h3, h4");
    const collectedHeadings: {
      id: string;
      text: string;
      level: number;
    }[] = [];
    const usedIds = new Set<string>();

    headingElements.forEach((heading, index) => {
      if (heading.closest(".expand-control, .codeHeader, .code-header")) return;

      const text = heading.textContent?.trim() || "";
      if (!text) return;

      const slug =
        text
          .toLowerCase()
          .replace(/[^\w\s-]/g, "")
          .replace(/\s+/g, "-")
          .substring(0, 40) || `section-${index}`;

      const existingId = heading.getAttribute("id");
      let id = existingId;
      if (!id || usedIds.has(id)) {
        id = `heading-${index}-${slug}`;
        heading.setAttribute("id", id);
      }
      usedIds.add(id);

      heading.setAttribute("data-slug", slug);
      if (existingId && existingId !== id) {
        heading.setAttribute("data-original-id", existingId);
      }

      // Inject hover-revealed section permalink button
      if (!heading.querySelector(".kb-heading-anchor")) {
        const anchorBtn = doc.createElement("button");
        anchorBtn.type = "button";
        anchorBtn.className = "kb-heading-anchor";
        anchorBtn.setAttribute("data-heading-anchor", id);
        anchorBtn.setAttribute("aria-label", `Copy link to "${text}"`);
        anchorBtn.setAttribute("title", "Copy link to this section");
        anchorBtn.innerHTML = HEADING_ANCHOR_INNER_HTML;
        heading.appendChild(anchorBtn);
      }

      const level = parseInt(heading.tagName.substring(1), 10);
      collectedHeadings.push({ id, text, level });
    });

    const toc: TocItem[] = [];
    if (collectedHeadings.length > 0) {
      const minLevel = Math.min(...collectedHeadings.map((h) => h.level));
      for (const h of collectedHeadings) {
        const diff = h.level - minLevel;
        if (diff <= 2) {
          toc.push({
            id: h.id,
            text: h.text,
            level: h.level,
            indent: diff as 0 | 1 | 2,
          });
        }
      }
    }

    return {
      processedHtml: doc.body.innerHTML,
      toc,
      excelEmbeds,
    };
  } catch (err) {
    console.error("Error parsing article HTML for TOC:", err);
    return { processedHtml: rawHtml, toc: [], excelEmbeds: [] };
  }
}

function ArticleSkeletonLoader() {
  return (
    <div className="min-h-screen flex flex-col bg-slate-50/50 w-full">
      <div className="h-15 sm:h-16 bg-slate-900 w-full animate-pulse" />
      <div className="h-12 border-b border-slate-200/80 bg-white w-full animate-pulse" />
      <div className="border-b border-slate-200/80 bg-white py-8 w-full">
        <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 space-y-4">
          <div className="h-6 w-36 bg-slate-100 rounded-full animate-pulse" />
          <div className="h-10 sm:h-12 w-3/4 max-w-3xl bg-slate-200 rounded-xl animate-pulse" />
          <div className="flex items-center gap-4 pt-1">
            <div className="h-5 w-28 bg-slate-100 rounded-md animate-pulse" />
            <div className="h-5 w-24 bg-slate-100 rounded-md animate-pulse" />
            <div className="h-5 w-32 bg-slate-100 rounded-md animate-pulse" />
          </div>
        </div>
      </div>
      <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-8 flex-1 flex flex-col lg:flex-row gap-8 xl:gap-10">
        <div className="flex-1 space-y-6">
          <div className="h-4 w-full max-w-2xl bg-slate-200/70 rounded animate-pulse" />
          <div className="h-4 w-11/12 max-w-2xl bg-slate-200/70 rounded animate-pulse" />
          <div className="h-4 w-4/5 max-w-xl bg-slate-200/70 rounded animate-pulse" />
          <div className="h-72 w-full bg-slate-200/60 rounded-2xl animate-pulse my-8" />
          <div className="h-4 w-full max-w-2xl bg-slate-200/70 rounded animate-pulse" />
          <div className="h-4 w-5/6 max-w-xl bg-slate-200/70 rounded animate-pulse" />
        </div>
        <div className="w-80 2xl:w-96 hidden lg:block space-y-5">
          <div className="h-56 bg-slate-200/60 rounded-2xl animate-pulse" />
          <div className="h-48 bg-slate-200/60 rounded-2xl animate-pulse" />
        </div>
      </div>
    </div>
  );
}

function ArticleViewerContent() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const rawId = params?.id;
  const articleId = Array.isArray(rawId) ? rawId[0] : rawId;
  const serviceDeskId = searchParams.get("serviceDeskId");
  const requestTypeId = searchParams.get("requestTypeId");

  const { spaces } = useJsmSpaces();

  const [articleData, setArticleData] = useState<ArticleData | null>(null);
  const [loading, setLoading] = useState(Boolean(articleId));
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [activeTocId, setActiveTocId] = useState<string>("");
  const [readingProgress, setReadingProgress] = useState<number>(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [lightboxFallback, setLightboxFallback] = useState<string | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  // In-page search modal state (Ctrl+K / sticky bar search)
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(0);
  const [globalRequestTypes, setGlobalRequestTypes] = useState<
    RequestTypeWithGroup[]
  >([]);
  const [hasLoadedCatalog, setHasLoadedCatalog] = useState(false);
  const [lockedNoticeType, setLockedNoticeType] =
    useState<RequestTypeWithGroup | null>(null);
  const [mountedExcelTargets, setMountedExcelTargets] = useState<
    MountedExcelTarget[]
  >([]);

  const articleBodyRef = useRef<HTMLElement | null>(null);
  const htmlContainerRef = useRef<HTMLDivElement | null>(null);
  const desktopTocNavRef = useRef<HTMLElement | null>(null);
  const searchModalInputRef = useRef<HTMLInputElement | null>(null);

  // Reset viewer state synchronously during render whenever articleId or serviceDeskId changes
  const requestKey = articleId ? `${articleId}::${serviceDeskId || ""}` : "";
  const [prevRequestKey, setPrevRequestKey] = useState(requestKey);
  if (prevRequestKey !== requestKey) {
    setPrevRequestKey(requestKey);
    setArticleData(null);
    setFetchError(null);
    setLoading(Boolean(articleId));
    setActiveTocId("");
    setReadingProgress(0);
    setMobileTocOpen(false);
    setLightboxImage(null);
    setLightboxFallback(null);
    setIsSearchOpen(false);
    setMountedExcelTargets([]);
  }

  const { kbResults, kbLoading } = useKnowledgeBase({ searchQuery });

  const enrichedRequestTypes = useMemo(() => {
    if (spaces.length === 0) return globalRequestTypes;
    const spaceMap = new Map(spaces.map((s) => [String(s.id), s]));
    return globalRequestTypes.map((rt) => {
      const sp = rt.serviceDeskId
        ? spaceMap.get(String(rt.serviceDeskId))
        : undefined;
      return {
        ...rt,
        spaceName: rt.spaceName || sp?.projectName,
        spaceKey: rt.spaceKey || (sp?.projectKey as string | undefined),
      };
    });
  }, [globalRequestTypes, spaces]);

  const matchingRequestTypes = useMemo(() => {
    return filterRequestTypesForSearch(searchQuery, enrichedRequestTypes);
  }, [searchQuery, enrichedRequestTypes]);

  const filteredKbSearchResults = useMemo(() => {
    return kbResults.slice(0, 6);
  }, [kbResults]);

  // Lazily load global request types the first time in-page search opens
  useEffect(() => {
    if (!isSearchOpen || hasLoadedCatalog) return;
    let active = true;
    fetch("/api/jsm/request-types?serviceDeskId=all")
      .then(async (res) => {
        const data = await res.json();
        if (active && Array.isArray(data)) {
          setGlobalRequestTypes(data);
          setHasLoadedCatalog(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isSearchOpen, hasLoadedCatalog]);

  // Focus search input when modal opens
  useEffect(() => {
    if (isSearchOpen) {
      const timer = window.setTimeout(() => {
        searchModalInputRef.current?.focus();
      }, 40);
      return () => window.clearTimeout(timer);
    }
  }, [isSearchOpen]);

  const openSearchModal = useCallback(() => {
    setIsSearchOpen(true);
  }, []);

  const handleSelectSearchRequestType = useCallback(
    (rt: RequestTypeWithGroup) => {
      setIsSearchOpen(false);
      setSearchQuery("");

      if (rt.isLocked) {
        setLockedNoticeType(rt);
        return;
      }

      const prodDomain = "https://emsmc1.atlassian.net";
      let deskId = rt.serviceDeskId || serviceDeskId || "4";

      const isIT =
        deskId === "1" ||
        deskId === "4" ||
        rt.spaceKey === "ITSD" ||
        rt.spaceKey === "IT" ||
        (rt.spaceName &&
          rt.spaceName.toLowerCase().includes("information technology")) ||
        (rt.spaceName && rt.spaceName.toLowerCase().includes("it service"));

      if (isIT) {
        deskId = "4";
      }

      let targetUrl = rt.portalUrl;
      if (targetUrl) {
        if (
          isIT ||
          targetUrl.includes("/customer/1/") ||
          targetUrl.includes("/portal/1/") ||
          targetUrl.includes("/customer/portal/1/")
        ) {
          targetUrl = targetUrl
            .replace(/\/customer\/1\//g, "/servicedesk/customer/portal/4/")
            .replace(
              /\/customer\/portal\/1\//g,
              "/servicedesk/customer/portal/4/",
            )
            .replace(
              /\/servicedesk\/customer\/portal\/1\//g,
              "/servicedesk/customer/portal/4/",
            )
            .replace(/\/portal\/1\//g, "/servicedesk/customer/portal/4/");
        }
      }

      if (!targetUrl) {
        targetUrl = `${prodDomain}/servicedesk/customer/portal/${deskId}/create/${rt.id}`;
      }

      if (targetUrl.includes("/customer/4/create/")) {
        targetUrl = targetUrl.replace(
          "/customer/4/create/",
          "/servicedesk/customer/portal/4/create/",
        );
      }

      if (targetUrl.includes("sandbox")) {
        targetUrl = targetUrl.replace(
          /https:\/\/[^/]*sandbox[^/]*\.atlassian\.net/gi,
          prodDomain,
        );
      }
      if (!targetUrl.startsWith("http")) {
        targetUrl = `${prodDomain}${targetUrl.startsWith("/") ? "" : "/"}${targetUrl}`;
      }

      window.open(targetUrl, "_blank", "noopener,noreferrer");
    },
    [serviceDeskId],
  );

  const openLightbox = useCallback(
    (src: string, fallbackSrc?: string | null) => {
      let fullUrl = src;
      if (fullUrl.includes("/api/jsm/knowledgebase/image")) {
        try {
          const u = new URL(fullUrl, window.location.origin);
          const raw = u.searchParams.get("url");
          if (raw && isProxyUrlLikelyImage(fullUrl)) {
            const inner = new URL(raw, window.location.origin);
            inner.pathname = inner.pathname.replace(
              /\/thumbnails\//g,
              "/attachments/",
            );
            inner.searchParams.delete("width");
            inner.searchParams.delete("height");
            inner.searchParams.delete("maxWidth");
            inner.searchParams.delete("maxHeight");
            u.searchParams.set("url", inner.toString());
            u.searchParams.set("full", "1");
          }
          fullUrl = u.pathname + u.search;
        } catch {
          // keep fullUrl as is
        }
      }
      setLightboxImage(fullUrl);
      setLightboxFallback(
        fallbackSrc && fallbackSrc !== fullUrl ? fallbackSrc : null,
      );
      setZoom(1);
      setPan({ x: 0, y: 0 });
    },
    [],
  );

  const closeLightbox = useCallback(() => {
    setLightboxImage(null);
    setLightboxFallback(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
  }, []);

  // Prevent background scroll when lightbox is open
  useEffect(() => {
    if (lightboxImage) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [lightboxImage]);

  // Keyboard shortcuts for lightbox
  useEffect(() => {
    if (!lightboxImage) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeLightbox();
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)));
      } else if (e.key === "-" || e.key === "_") {
        setZoom((z) => {
          const newZ = Math.max(0.5, +(z - 0.25).toFixed(2));
          if (newZ <= 1) setPan({ x: 0, y: 0 });
          return newZ;
        });
      } else if (e.key === "0") {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [lightboxImage, closeLightbox]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY < 0) {
      setZoom((z) => Math.min(4, +(z + 0.2).toFixed(2)));
    } else {
      setZoom((z) => {
        const newZ = Math.max(0.5, +(z - 0.2).toFixed(2));
        if (newZ <= 1) setPan({ x: 0, y: 0 });
        return newZ;
      });
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleDoubleClick = () => {
    if (zoom === 1) {
      setZoom(2);
    } else {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  };

  const USE_NATIVE_PORTAL = true;

  const displayedError = !articleId ? "Article ID is missing." : fetchError;
  const isPageLoading = Boolean(articleId) && loading;

  const matchedSpaceName = useMemo(() => {
    if (!serviceDeskId || spaces.length === 0) return null;
    const match = spaces.find((s) => String(s.id) === String(serviceDeskId));
    return match?.projectName || null;
  }, [serviceDeskId, spaces]);

  // Fetch article data asynchronously and reset scroll on navigation
  useEffect(() => {
    if (!articleId) return;

    if (typeof window !== "undefined" && !window.location.hash) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }

    const controller = new AbortController();
    let isMounted = true;

    fetch(
      `/api/jsm/knowledgebase/articleUrl?articleId=${encodeURIComponent(
        articleId,
      )}&serviceDeskId=${encodeURIComponent(serviceDeskId || "")}`,
      {
        cache: "no-store",
        signal: controller.signal,
      },
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load article");
        if (isMounted) {
          setArticleData({
            title: data.title,
            htmlContent: data.htmlContent,
            mappedRequestTypeId: data.mappedRequestTypeId,
            baseUrl: data.baseUrl,
            lastModified: data.lastModified,
            author: data.author,
            spaceName: data.spaceName,
            spaceKey: data.spaceKey,
          });
          setFetchError(null);
        }
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        console.error("Failed to load article", err);
        if (isMounted) {
          setFetchError(
            err?.message ||
              "Unable to load this knowledge base article. Please check your network or permissions.",
          );
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [articleId, serviceDeskId]);

  // Keep browser tab title synced with active article
  useEffect(() => {
    if (articleData?.title) {
      document.title = `${articleData.title} | EMS|MC Service Desk`;
    }
  }, [articleData?.title]);

  const htmlContent = articleData?.htmlContent;
  const { processedHtml, toc, excelEmbeds } = useMemo(() => {
    if (!htmlContent) return { processedHtml: "", toc: [], excelEmbeds: [] };
    return processHtmlAndExtractToc(htmlContent);
  }, [htmlContent]);

  // Resolve DOM mount containers for embedded Excel spreadsheets after HTML commits
  useEffect(() => {
    if (isPageLoading || excelEmbeds.length === 0) return;

    const rafId = window.requestAnimationFrame(() => {
      const root = htmlContainerRef.current;
      if (!root) return;

      const resolved: MountedExcelTarget[] = [];
      for (const embed of excelEmbeds) {
        const el = root.querySelector<HTMLElement>(
          `[data-excel-slot="${embed.slotId}"]`,
        );
        if (el) {
          resolved.push({
            slotId: embed.slotId,
            element: el,
            props: embed.props,
          });
        }
      }
      setMountedExcelTargets(resolved);
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [isPageLoading, processedHtml, excelEmbeds]);

  const readingTime = useMemo(() => {
    return calculateReadingTime(articleData?.htmlContent || "");
  }, [articleData?.htmlContent]);

  const formattedDate = useMemo(() => {
    return formatDate(articleData?.lastModified);
  }, [articleData?.lastModified]);

  // Position-aware Scroll Spy for TOC + Reading Progress calculation
  useEffect(() => {
    if (isPageLoading || !articleData) return;

    let rafId: number | null = null;

    const updateScrollMetrics = () => {
      rafId = null;
      const header = document.querySelector("header");
      const subNav = document.querySelector("section[data-article-subnav]");
      const headerH = header ? header.getBoundingClientRect().height : 64;
      const subNavH = subNav ? subNav.getBoundingClientRect().height : 50;
      const stickyOffset = headerH + subNavH;

      // 1. Update Reading Progress (0 - 100%)
      const articleEl = articleBodyRef.current;
      if (articleEl) {
        const rect = articleEl.getBoundingClientRect();
        const viewportHeight = window.innerHeight;
        const totalScrollable =
          rect.height - Math.max(200, viewportHeight - stickyOffset - 120);

        if (window.scrollY <= 8) {
          setReadingProgress(0);
        } else if (totalScrollable <= 0) {
          setReadingProgress(rect.top < stickyOffset + 40 ? 100 : 0);
        } else {
          const consumed = stickyOffset + 32 - rect.top;
          const pct = Math.max(
            0,
            Math.min(100, (consumed / totalScrollable) * 100),
          );
          setReadingProgress(pct);
        }
      }

      // 2. Update Active TOC Heading reliably when scrolling both down and up
      if (toc.length > 0) {
        const atPageBottom =
          window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 28;

        if (atPageBottom) {
          setActiveTocId(toc[toc.length - 1].id);
          return;
        }

        const spyThreshold = stickyOffset + 56;
        let currentId = toc[0].id;

        for (const item of toc) {
          const el = document.getElementById(item.id);
          if (!el) continue;
          // Skip headings currently hidden inside a collapsed Expand macro
          if (el.offsetParent === null) continue;

          if (el.getBoundingClientRect().top <= spyThreshold) {
            currentId = item.id;
          } else {
            break;
          }
        }

        setActiveTocId(currentId);
      }
    };

    const onScrollOrResize = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateScrollMetrics);
      }
    };

    updateScrollMetrics();
    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [isPageLoading, articleData, toc]);

  // Keep active TOC item visible inside the scrollable desktop TOC sidebar
  useEffect(() => {
    if (!activeTocId || !desktopTocNavRef.current) return;
    const nav = desktopTocNavRef.current;
    const activeBtn = nav.querySelector<HTMLElement>(
      `[data-toc-id="${CSS.escape(activeTocId)}"]`,
    );
    if (!activeBtn) return;

    const navRect = nav.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (btnRect.top < navRect.top + 12 || btnRect.bottom > navRect.bottom - 12) {
      activeBtn.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeTocId]);

  const handleHomeClick = useCallback(() => {
    const fromHome = searchParams.get("fromHome") === "true";
    if (fromHome) {
      router.push("/");
    } else {
      router.push(serviceDeskId ? `/?space=${serviceDeskId}` : "/");
    }
  }, [router, searchParams, serviceDeskId]);

  const handleSpaceClick = useCallback(() => {
    if (serviceDeskId) {
      router.push(`/?space=${serviceDeskId}`);
    } else {
      router.push("/");
    }
  }, [router, serviceDeskId]);

  const handleSubmitTicket = useCallback(() => {
    const finalRequestTypeId =
      requestTypeId || articleData?.mappedRequestTypeId;

    if (USE_NATIVE_PORTAL && articleData?.baseUrl) {
      const normalizedDeskId =
        serviceDeskId === "1" ? "4" : serviceDeskId || (finalRequestTypeId ? "4" : null);

      if (finalRequestTypeId && normalizedDeskId) {
        const targetUrl = `${articleData.baseUrl}/servicedesk/customer/portal/${normalizedDeskId}/create/${finalRequestTypeId}`;
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      } else if (normalizedDeskId) {
        window.open(
          `${articleData.baseUrl}/servicedesk/customer/portal/${normalizedDeskId}`,
          "_blank",
          "noopener,noreferrer",
        );
      } else {
        window.open(
          `${articleData.baseUrl}/servicedesk/customer/portals`,
          "_blank",
          "noopener,noreferrer",
        );
      }
    } else {
      if (finalRequestTypeId && serviceDeskId) {
        router.push(
          `/?space=${serviceDeskId}&request=${finalRequestTypeId}&forceForm=true`,
        );
      } else if (serviceDeskId) {
        router.push(`/?space=${serviceDeskId}`);
      } else {
        router.push("/");
      }
    }
  }, [USE_NATIVE_PORTAL, articleData, requestTypeId, router, serviceDeskId]);

  const handleCopyLink = useCallback(() => {
    if (typeof window !== "undefined") {
      navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      toast.success("Article link copied to clipboard");
      setTimeout(() => setCopiedLink(false), 2500);
    }
  }, []);

  const scrollToHeading = useCallback((id: string) => {
    if (!id || typeof window === "undefined") return;

    const cleanId = id.replace(/^#/, "").trim();
    if (!cleanId) return;

    let element = document.getElementById(cleanId);
    if (!element) {
      try {
        element = document.getElementById(decodeURIComponent(cleanId));
      } catch {}
    }

    if (!element) {
      const lower = cleanId.toLowerCase();
      element =
        document.querySelector(`[data-slug="${lower}"]`) ||
        document.querySelector(`[data-original-id="${cleanId}"]`) ||
        document.querySelector(`[name="${cleanId}"]`) ||
        document.querySelector(`[name="${lower}"]`) ||
        document.querySelector(`[id*="${lower}"]`) ||
        null;
    }

    if (!element) {
      const lower = cleanId.toLowerCase();
      const allHeadings = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".kb-article-content h1, .kb-article-content h2, .kb-article-content h3, .kb-article-content h4, .kb-article-content h5, .kb-article-content h6",
        ),
      );
      element =
        allHeadings.find((h) => {
          const headingText = h.textContent?.trim().toLowerCase() || "";
          return headingText === lower || headingText.includes(lower);
        }) || null;
    }

    if (element) {
      // If heading lives inside a collapsed Expand macro, open it automatically first
      const collapsedExpand = element.closest(
        '.expand-container[data-expanded="false"]',
      );
      if (collapsedExpand) {
        collapsedExpand.setAttribute("data-expanded", "true");
        collapsedExpand
          .querySelector(".expand-control")
          ?.setAttribute("aria-expanded", "true");
        collapsedExpand
          .querySelector(".expand-content")
          ?.classList.remove("expand-hidden");
      }

      const header = document.querySelector("header");
      const subNav = document.querySelector("section[data-article-subnav]");
      const headerHeight = header ? header.getBoundingClientRect().height : 64;
      const subNavHeight = subNav ? subNav.getBoundingClientRect().height : 50;
      const totalStickyHeight = headerHeight + subNavHeight;
      const extraBuffer = 28;

      const elementRect = element.getBoundingClientRect();
      const targetScrollY =
        window.scrollY + elementRect.top - totalStickyHeight - extraBuffer;

      window.scrollTo({
        top: Math.max(0, targetScrollY),
        behavior: "smooth",
      });

      if (element.id) {
        setActiveTocId(element.id);
        if (window.history?.pushState) {
          window.history.pushState(null, "", `#${element.id}`);
        }
      }
      setMobileTocOpen(false);
    }
  }, []);

  useEffect(() => {
    if (!loading && articleData && typeof window !== "undefined") {
      const hash = window.location.hash;
      if (hash) {
        const id = hash.replace(/^#/, "");
        const timer = setTimeout(() => {
          scrollToHeading(id);
        }, 150);
        return () => clearTimeout(timer);
      }
    }
  }, [loading, articleData, scrollToHeading]);

  const toggleExpandControl = useCallback((expandControl: HTMLElement) => {
    const container = expandControl.closest(".expand-container");
    if (!container) return;
    const content = container.querySelector(".expand-content");
    const isCurrentlyExpanded =
      container.getAttribute("data-expanded") === "true";
    const nextState = !isCurrentlyExpanded;

    container.setAttribute("data-expanded", nextState ? "true" : "false");
    expandControl.setAttribute("aria-expanded", nextState ? "true" : "false");
    if (content) {
      if (nextState) {
        content.classList.remove("expand-hidden");
      } else {
        content.classList.add("expand-hidden");
      }
    }
  }, []);

  const handleArticleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const target = e.target as HTMLElement;
      const expandControl = target.closest(
        ".expand-control",
      ) as HTMLElement | null;
      if (expandControl) {
        e.preventDefault();
        toggleExpandControl(expandControl);
      }
    },
    [toggleExpandControl],
  );

  const handleArticleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;

      // Ignore clicks originating inside embedded interactive spreadsheet viewers
      if (target.closest("[data-kb-excel-viewer]")) {
        return;
      }

      // 1. One-click Code Block Copy button
      const copyBtn = target.closest(
        "[data-copy-code]",
      ) as HTMLButtonElement | null;
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();

        const wrapper =
          copyBtn.closest(".kb-code-wrapper") || copyBtn.parentElement;
        const codeSource =
          wrapper?.querySelector("table.syntaxhighlighterTable td.code") ||
          wrapper?.querySelector("pre") ||
          wrapper?.querySelector("code");

        const codeText = codeSource?.textContent ?? "";
        if (codeText && typeof navigator !== "undefined") {
          navigator.clipboard.writeText(codeText);
          copyBtn.setAttribute("data-copied", "true");
          const label = copyBtn.querySelector(".kb-copy-label");
          if (label) label.textContent = "Copied";
          toast.success("Code copied to clipboard");

          window.setTimeout(() => {
            copyBtn.removeAttribute("data-copied");
            if (label) label.textContent = "Copy";
          }, 2000);
        }
        return;
      }

      // 2. Section Heading Permalink (#) Copy button
      const headingAnchorBtn = target.closest(
        "[data-heading-anchor]",
      ) as HTMLButtonElement | null;
      if (headingAnchorBtn) {
        e.preventDefault();
        e.stopPropagation();

        const headingId = headingAnchorBtn.getAttribute("data-heading-anchor");
        if (headingId && typeof window !== "undefined") {
          const url = `${window.location.origin}${window.location.pathname}${window.location.search}#${headingId}`;
          navigator.clipboard.writeText(url);
          if (window.history?.replaceState) {
            window.history.replaceState(null, "", `#${headingId}`);
          }
          setActiveTocId(headingId);
          headingAnchorBtn.setAttribute("data-copied", "true");
          toast.success("Section link copied");

          window.setTimeout(() => {
            headingAnchorBtn.removeAttribute("data-copied");
          }, 2000);
        }
        return;
      }

      // 3. Confluence Expand / Collapsible Accordion Header
      const expandControl = target.closest(
        ".expand-control",
      ) as HTMLElement | null;
      if (expandControl) {
        e.preventDefault();
        e.stopPropagation();
        toggleExpandControl(expandControl);
        return;
      }

      // 4. Image click -> Lightbox
      const img =
        target.tagName.toLowerCase() === "img"
          ? (target as HTMLImageElement)
          : target.closest("img");

      if (img) {
        e.preventDefault();
        e.stopPropagation();

        const inlineSrc = img.getAttribute("src") || img.currentSrc || img.src;
        const fullSrc =
          img.getAttribute("data-full-src") ||
          img.getAttribute("data-image-src") ||
          img.getAttribute("data-original-src") ||
          inlineSrc;

        const parentLink = img.closest("a");
        const linkHref = parentLink?.getAttribute("href");
        const effectiveSrc = fullSrc || linkHref;

        if (effectiveSrc) {
          if (isProxyUrlLikelyImage(effectiveSrc)) {
            openLightbox(effectiveSrc, inlineSrc);
          } else {
            window.open(effectiveSrc, "_blank", "noopener,noreferrer");
          }
        }
        return;
      }

      // 5. Anchor links (attachments, same-page #hashes, and cross-linked /article/{id} pages)
      const anchor = target.closest("a");
      if (anchor) {
        const href = anchor.getAttribute("href");
        if (!href) return;

        if (
          href.includes("/api/jsm/knowledgebase/image") ||
          href.includes("/attachments/") ||
          href.includes("/thumbnails/") ||
          href.match(/\.(png|jpe?g|gif|webp|svg)($|\?)/i)
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (isProxyUrlLikelyImage(href)) {
            openLightbox(href);
          } else {
            window.open(href, "_blank", "noopener,noreferrer");
          }
          return;
        }

        if (href.startsWith("#")) {
          e.preventDefault();
          const targetId = href.substring(1);
          if (targetId) {
            scrollToHeading(targetId);
          }
          return;
        }

        // Smooth Next.js client-side navigation for cross-linked portal KB articles
        if (
          href.startsWith("/article/") &&
          e.button === 0 &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.shiftKey &&
          !e.altKey
        ) {
          e.preventDefault();
          router.push(href);
        }
      }
    },
    [scrollToHeading, openLightbox, router, toggleExpandControl],
  );

  const handleArticleImageError = useCallback(
    (e: React.SyntheticEvent<HTMLElement>) => {
      const target = e.target;
      if (!(target instanceof HTMLImageElement)) return;

      const step = Number(target.dataset.retryStep || "0");
      if (step >= 2) return;

      if (target.hasAttribute("srcset")) {
        target.removeAttribute("srcset");
      }

      const currentAttrSrc = target.getAttribute("src") || target.src;
      if (
        step === 0 &&
        currentAttrSrc &&
        currentAttrSrc.includes("/api/jsm/knowledgebase/image")
      ) {
        target.dataset.retryStep = "1";
        try {
          const u = new URL(currentAttrSrc, window.location.origin);
          u.searchParams.set("fallback", "1");
          u.searchParams.set("retry", "1");
          target.src = u.pathname + u.search;
          return;
        } catch {
          // proceed to full-src fallback
        }
      }

      const fullAttrSrc = target.getAttribute("data-full-src");
      if (fullAttrSrc && fullAttrSrc !== currentAttrSrc) {
        target.dataset.retryStep = "2";
        try {
          const u = new URL(fullAttrSrc, window.location.origin);
          u.searchParams.set("fallback", "1");
          u.searchParams.set("retry", "2");
          target.src = u.pathname + u.search;
        } catch {
          target.src = fullAttrSrc;
        }
      } else {
        target.dataset.retryStep = "2";
      }
    },
    [],
  );

  const totalSearchItems =
    filteredKbSearchResults.length + matchingRequestTypes.length;

  const handleSearchModalKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (totalSearchItems === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedSearchIndex((prev) =>
        prev < totalSearchItems - 1 ? prev + 1 : 0,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedSearchIndex((prev) =>
        prev > 0 ? prev - 1 : totalSearchItems - 1,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const clampedIdx = Math.min(selectedSearchIndex, totalSearchItems - 1);
      if (clampedIdx < filteredKbSearchResults.length) {
        const targetArticle = filteredKbSearchResults[clampedIdx];
        const targetHref =
          targetArticle?.portalUrl || targetArticle?.content?.iframeSrc;
        if (targetHref) {
          setIsSearchOpen(false);
          setSearchQuery("");
          if (targetHref.startsWith("/")) {
            router.push(targetHref);
          } else {
            window.open(targetHref, "_blank", "noopener,noreferrer");
          }
        }
      } else {
        const rtIdx = clampedIdx - filteredKbSearchResults.length;
        const targetRt = matchingRequestTypes[rtIdx];
        if (targetRt) {
          handleSelectSearchRequestType(targetRt);
        }
      }
    }
  };

  if (isPageLoading) {
    return <ArticleSkeletonLoader />;
  }

  const effectiveSpaceName =
    matchedSpaceName || articleData?.spaceName || "Knowledge Base";

  const getTocIndentClass = (indent: 0 | 1 | 2, isMobile: boolean) => {
    if (isMobile) {
      if (indent === 2) return "pl-8 text-[11px]";
      if (indent === 1) return "pl-5 text-xs";
      return "pl-2 text-xs font-medium";
    }
    if (indent === 2) return "pl-6 text-[11px]";
    if (indent === 1) return "pl-4 text-xs";
    return "pl-2.5 text-xs font-medium";
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50/40 font-sans selection:bg-blue-600 selection:text-white w-full">
      {/* 1. Global Header (Ctrl+K opens in-page search modal without leaving the article) */}
      <Header
        onHomeClick={handleHomeClick}
        currentSpaceName={
          effectiveSpaceName !== "Knowledge Base"
            ? effectiveSpaceName
            : undefined
        }
        onSearchFocus={openSearchModal}
      />

      {/* 2. Sticky Sub-Navigation Breadcrumb Bar + In-Page Search + Reading Progress */}
      <section
        data-article-subnav="true"
        className="w-full bg-white/95 border-b border-slate-200/80 sticky top-15 sm:top-16 z-40 backdrop-blur-md transition-shadow relative"
      >
        <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-2.5 flex items-center justify-between gap-3">
          <nav
            aria-label="Breadcrumb"
            className="flex items-center gap-1.5 text-xs sm:text-sm text-slate-500 overflow-x-auto whitespace-nowrap no-scrollbar py-0.5 min-w-0 flex-1"
          >
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push("/")}
              className="h-7 px-2 text-xs font-medium text-slate-500 hover:text-blue-600 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
            >
              <Compass className="w-4 h-4 text-slate-400 shrink-0" />
              <span>Help Center</span>
            </Button>

            <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />

            <Button
              variant="ghost"
              size="sm"
              onClick={handleSpaceClick}
              className="h-7 px-2 text-xs font-medium text-slate-500 hover:text-blue-600 cursor-pointer shrink-0"
            >
              {effectiveSpaceName}
            </Button>

            <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />

            <span className="font-semibold text-slate-900 truncate px-1">
              {articleData?.title || "Article Details"}
            </span>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {/* In-Page Search Trigger */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openSearchModal}
              aria-label="Search articles and request types (Ctrl+K)"
              className="h-8 px-2.5 sm:px-3 text-xs font-medium text-slate-500 hover:text-slate-900 bg-slate-50/90 hover:bg-slate-100 rounded-xl border border-slate-200 cursor-pointer gap-2 sm:w-52 md:w-64 justify-between"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="hidden sm:inline truncate">
                  Search articles &amp; requests...
                </span>
              </span>
              <kbd className="hidden md:inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 bg-white border border-slate-200/90 rounded-md shrink-0">
                Ctrl K
              </kbd>
            </Button>

            {articleData && !displayedError && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyLink}
                className="h-8 px-2.5 sm:px-3 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 rounded-xl border border-slate-200 cursor-pointer shrink-0 gap-1.5"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-600">Copied</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5 text-slate-400" />
                    <span className="hidden sm:inline">Copy Link</span>
                  </>
                )}
              </Button>
            )}
          </div>
        </div>

        {/* Reading Progress Bar */}
        {articleData && !displayedError && (
          <div
            aria-hidden="true"
            className="w-full h-0.5 bg-transparent overflow-hidden pointer-events-none"
          >
            <div
              className="h-full bg-linear-to-r from-blue-600 via-indigo-500 to-sky-500 transition-[width] duration-150 ease-out"
              style={{ width: `${readingProgress}%` }}
            />
          </div>
        )}
      </section>

      {/* 3. Error Banner */}
      {displayedError && !isPageLoading && (
        <main className="flex-1 max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-16 flex items-center justify-center">
          <Card className="max-w-2xl w-full p-8 sm:p-12 text-center space-y-4 shadow-sm border-rose-200/80 bg-white">
            <div className="w-14 h-14 bg-rose-50 text-rose-500 rounded-2xl flex items-center justify-center mx-auto">
              <AlertCircle className="w-7 h-7" />
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900">
              Article Unavailable
            </h2>
            <p className="text-slate-600 text-sm leading-relaxed">
              {displayedError}
            </p>
            <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
              <Button
                type="button"
                onClick={handleHomeClick}
                className="px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-sm font-semibold transition-colors cursor-pointer min-h-[44px]"
              >
                Return to Help Center
              </Button>
            </div>
          </Card>
        </main>
      )}

      {/* 4. Constrained Enterprise Article View */}
      {articleData && !isPageLoading && !displayedError && (
        <>
          {/* Article Header Canvas */}
          <header className="w-full bg-white border-b border-slate-200 py-7 lg:py-9">
            <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10">
              <div className="space-y-4 max-w-4xl">
                <Badge
                  variant="secondary"
                  className="inline-flex items-center gap-2 px-3 py-1 bg-blue-50 border border-blue-100 text-blue-700 text-xs font-semibold tracking-wide"
                >
                  <BookOpen className="w-3.5 h-3.5 text-blue-600" />
                  <span>{effectiveSpaceName}</span>
                </Badge>

                <h1 className="text-2xl sm:text-3xl md:text-4xl font-extrabold text-slate-900 tracking-tight leading-[1.15]">
                  {articleData.title}
                </h1>

                <div className="flex flex-wrap items-center gap-y-2 gap-x-6 text-xs sm:text-sm text-slate-500 pt-1">
                  <div className="inline-flex items-center gap-1.5 font-medium">
                    <Clock className="w-4 h-4 text-slate-400" />
                    <span>{readingTime} min read</span>
                  </div>

                  {formattedDate && (
                    <div className="inline-flex items-center gap-1.5 font-medium">
                      <Calendar className="w-4 h-4 text-slate-400" />
                      <span>Updated {formattedDate}</span>
                    </div>
                  )}

                  {articleData.author && (
                    <div className="inline-flex items-center gap-1.5 font-medium">
                      <User className="w-4 h-4 text-slate-400" />
                      <span>{articleData.author}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </header>

          {/* Centered Content & Sidebar Grid */}
          <main className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-8 flex-1">
            <div className="flex flex-col lg:flex-row items-start gap-8 xl:gap-10 w-full">
              {/* Main Reading Column */}
              <div className="flex-1 min-w-0 w-full space-y-6">
                {/* Document Container */}
                <Card className="w-full bg-white rounded-2xl border border-slate-200/80 p-6 sm:p-8 xl:p-10 shadow-xs">
                  {/* Mobile TOC Accordion */}
                  {toc.length > 0 && (
                    <Card className="block lg:hidden mb-8 bg-slate-50 border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setMobileTocOpen((prev) => !prev)}
                        className="w-full px-4 py-3 h-auto bg-slate-100/80 flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider rounded-none cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <BookOpen className="w-3.5 h-3.5 text-blue-600" />
                          <span>Table of Contents ({toc.length} sections)</span>
                        </div>
                        <ChevronDown
                          className={`w-4 h-4 transition-transform duration-200 ${
                            mobileTocOpen ? "rotate-180" : ""
                          }`}
                        />
                      </Button>
                      {mobileTocOpen && (
                        <nav className="p-3 space-y-1 divide-y divide-slate-100">
                          {toc.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => scrollToHeading(item.id)}
                              className={`block w-full text-left py-2 transition-colors cursor-pointer ${getTocIndentClass(
                                item.indent,
                                true,
                              )} ${
                                activeTocId === item.id
                                  ? "text-blue-600 font-semibold"
                                  : "text-slate-600 hover:text-slate-900"
                              }`}
                            >
                              {item.text}
                            </button>
                          ))}
                        </nav>
                      )}
                    </Card>
                  )}

                  {/* Article Document Body */}
                  <article
                    ref={articleBodyRef}
                    onClick={handleArticleClick}
                    onKeyDown={handleArticleKeyDown}
                    onErrorCapture={handleArticleImageError}
                    className="w-full"
                  >
                    <MemoizedArticleHtml
                      html={processedHtml}
                      containerRef={htmlContainerRef}
                    />
                    {mountedExcelTargets.map((target) =>
                      createPortal(
                        <ExcelSheetViewer
                          key={target.slotId}
                          {...target.props}
                        />,
                        target.element,
                      ),
                    )}
                  </article>
                </Card>

                {/* End-of-Article Support Escalation Banner (Always accessible on Mobile/Tablet + Bottom of Long Guides) */}
                <Card className="w-full bg-linear-to-br from-slate-950 via-slate-900 to-slate-800 text-white rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start sm:items-center gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-blue-500/20 text-blue-400 border border-blue-500/25 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                      <MessageSquare className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="font-bold text-sm sm:text-base text-white">
                        Still need help after reading this guide?
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                        Submit a support request directly to our helpdesk
                        specialists for personalized assistance.
                      </p>
                    </div>
                  </div>

                  <Button
                    type="button"
                    onClick={handleSubmitTicket}
                    className="w-full sm:w-auto py-2.5 px-5 bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer min-h-[42px] shrink-0"
                  >
                    <span>Submit Support Request</span>
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </Card>
              </div>

              {/* Sticky Desktop Sidebar */}
              <aside className="w-full lg:w-80 2xl:w-88 shrink-0 hidden lg:block sticky top-36 self-start space-y-6">
                {/* On This Page (Table of Contents) */}
                {toc.length > 0 && (
                  <Card className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                    <div className="flex items-center justify-between gap-2 mb-3.5">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
                        <BookOpen className="w-3.5 h-3.5 text-blue-600" />
                        <span>On this page</span>
                      </div>
                      <span className="text-[11px] font-medium text-slate-400">
                        {Math.round(readingProgress)}%
                      </span>
                    </div>
                    <nav
                      ref={desktopTocNavRef}
                      className="space-y-0.5 max-h-[calc(100vh-22rem)] overflow-y-auto pr-1"
                    >
                      {toc.map((item) => {
                        const isActive = activeTocId === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-toc-id={item.id}
                            onClick={() => scrollToHeading(item.id)}
                            className={`block w-full text-left py-1.5 pr-2 transition-colors cursor-pointer rounded-md border-l-2 ${getTocIndentClass(
                              item.indent,
                              false,
                            )} ${
                              isActive
                                ? "text-blue-600 font-semibold bg-blue-50/70 border-blue-600"
                                : "text-slate-600 hover:text-slate-900 hover:bg-slate-50 border-transparent font-normal"
                            }`}
                          >
                            <span className="line-clamp-2 leading-snug">
                              {item.text}
                            </span>
                          </button>
                        );
                      })}
                    </nav>
                  </Card>
                )}

                {/* Direct Support Shortcut */}
                <Card className="bg-linear-to-br from-slate-950 via-slate-900 to-slate-800 text-white rounded-2xl p-5 shadow-sm space-y-3 border border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                      <MessageSquare className="w-4 h-4" />
                    </div>
                    <h4 className="font-bold text-sm text-white">
                      Need Direct Assistance?
                    </h4>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Submit a support request directly to our helpdesk
                    specialists.
                  </p>
                  <Button
                    type="button"
                    onClick={handleSubmitTicket}
                    className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer min-h-[38px]"
                  >
                    <span>Submit Support Request</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </Card>
              </aside>
            </div>
          </main>
        </>
      )}

      {/* 5. In-Page Omni-Search Modal (Ctrl+K / Sticky Bar Trigger) */}
      <Dialog
        open={isSearchOpen}
        onOpenChange={(open) => {
          setIsSearchOpen(open);
          if (!open) setSelectedSearchIndex(0);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="sm:max-w-2xl! top-[8vh]! sm:top-[13vh]! translate-y-0! p-0! gap-0! overflow-hidden rounded-2xl border border-slate-200/90 shadow-2xl bg-white"
        >
          <DialogTitle className="sr-only">
            Search Knowledge Base and Service Requests
          </DialogTitle>
          <DialogDescription className="sr-only">
            Type to search across help articles and service desk request types.
          </DialogDescription>

          {/* Search Input Bar */}
          <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200/80 bg-white">
            <Search className="size-5 text-blue-600 shrink-0" />
            <input
              ref={searchModalInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSelectedSearchIndex(0);
              }}
              onKeyDown={handleSearchModalKeyDown}
              placeholder="Search help articles or service requests..."
              className="flex-1 min-w-0 bg-transparent text-sm sm:text-base text-slate-900 placeholder:text-slate-400 outline-none"
            />
            {searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => {
                  setSearchQuery("");
                  setSelectedSearchIndex(0);
                  searchModalInputRef.current?.focus();
                }}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="size-4" />
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setIsSearchOpen(false)}
              className="text-[11px] font-mono text-slate-500 border-slate-200 cursor-pointer"
            >
              Esc
            </Button>
          </div>

          {/* Search Results Body */}
          <div className="max-h-[62vh] overflow-y-auto divide-y divide-slate-100">
            {!searchQuery.trim() ? (
              <div className="p-8 text-center space-y-2">
                <div className="size-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center mx-auto">
                  <BookOpen className="size-5" />
                </div>
                <p className="text-sm font-semibold text-slate-800">
                  Quick Portal Search
                </p>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Search for another troubleshooting article or jump straight to
                  a service request without losing your place.
                </p>
              </div>
            ) : (
              <>
                {kbLoading && filteredKbSearchResults.length === 0 && (
                  <div className="p-4 text-center text-xs sm:text-sm text-slate-500 flex items-center justify-center gap-2">
                    <Clock className="size-4 animate-spin text-blue-600" />
                    <span>Searching Knowledge Base...</span>
                  </div>
                )}

                {/* KB Articles Group */}
                {filteredKbSearchResults.length > 0 && (
                  <div>
                    <div className="px-4 py-2 bg-indigo-50/60 text-[11px] font-bold text-indigo-600 uppercase tracking-wider flex items-center gap-1.5">
                      <FileText className="size-3.5" />
                      <span>Help Articles</span>
                    </div>
                    {filteredKbSearchResults.map((article, idx) => {
                      const href =
                        article.portalUrl || article.content?.iframeSrc || "#";
                      const isCurrentArticle =
                        String(article.id) === String(articleId);
                      const isSelected = selectedSearchIndex === idx;
                      const isInternal = href.startsWith("/");

                      const content = (
                        <>
                          <div className="size-9 rounded-xl border border-indigo-200/80 bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0 mt-0.5">
                            <FileText className="size-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900 text-sm leading-snug line-clamp-1">
                                {article.title}
                              </span>
                              {isCurrentArticle && (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-2 py-0 bg-blue-50 text-blue-700 border border-blue-200 shrink-0"
                                >
                                  Current
                                </Badge>
                              )}
                            </div>
                            {article.excerpt && (
                              <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                                {article.excerpt.replace(/<[^>]+>/g, "")}
                              </p>
                            )}
                          </div>
                          <div className="shrink-0 flex items-center self-center text-blue-600 font-medium text-xs gap-1 pl-2">
                            <span className="hidden sm:inline">Read</span>
                            <ArrowRight className="size-3.5" />
                          </div>
                        </>
                      );

                      const rowClass = `w-full px-4 py-3 flex items-start gap-3 text-left transition-colors cursor-pointer border-b border-slate-100 last:border-0 ${
                        isSelected ? "bg-blue-50/70" : "hover:bg-slate-50"
                      }`;

                      return isInternal ? (
                        <Link
                          key={String(article.id || href)}
                          href={href}
                          onClick={() => {
                            setIsSearchOpen(false);
                            setSearchQuery("");
                          }}
                          className={rowClass}
                        >
                          {content}
                        </Link>
                      ) : (
                        <a
                          key={String(article.id || href)}
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setIsSearchOpen(false)}
                          className={rowClass}
                        >
                          {content}
                        </a>
                      );
                    })}
                  </div>
                )}

                {/* Service Requests Group */}
                {matchingRequestTypes.length > 0 && (
                  <div>
                    <div className="px-4 py-2 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                      <Layers className="size-3.5" />
                      <span>Service Requests</span>
                    </div>
                    {matchingRequestTypes.map((rt, idx) => {
                      const combinedIdx = filteredKbSearchResults.length + idx;
                      const isSelected = selectedSearchIndex === combinedIdx;

                      return (
                        <button
                          key={`${rt.serviceDeskId || ""}-${rt.id}`}
                          type="button"
                          onClick={() => handleSelectSearchRequestType(rt)}
                          className={`w-full px-4 py-3 flex items-start gap-3 text-left transition-colors cursor-pointer border-b border-slate-100 last:border-0 ${
                            isSelected ? "bg-blue-50/70" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className="size-9 rounded-xl border border-slate-200 bg-slate-50 text-slate-600 flex items-center justify-center shrink-0 mt-0.5">
                            <Layers className="size-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-slate-900 text-sm leading-snug">
                                {rt.name}
                              </span>
                              {rt.isLocked && (
                                <Badge
                                  variant="outline"
                                  className="inline-flex items-center gap-1 px-2 py-0 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border-amber-300"
                                >
                                  <Lock className="size-2.5 text-amber-600" />
                                  <span>Restricted</span>
                                </Badge>
                              )}
                              {rt.spaceName && (
                                <Badge
                                  variant="outline"
                                  className="px-2 py-0 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700 border-slate-200"
                                >
                                  {rt.spaceName}
                                </Badge>
                              )}
                            </div>
                            {rt.description && (
                              <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                                {rt.description}
                              </p>
                            )}
                          </div>
                          <div className="shrink-0 flex items-center self-center text-xs font-medium pl-2">
                            {rt.isLocked ? (
                              <span className="inline-flex items-center gap-1 text-amber-700">
                                <Lock className="size-3.5" />
                                <span className="hidden sm:inline">Locked</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-blue-600">
                                <span className="hidden sm:inline">Open</span>
                                <ArrowRight className="size-3.5" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {!kbLoading &&
                  filteredKbSearchResults.length === 0 &&
                  matchingRequestTypes.length === 0 && (
                    <div className="p-8 text-center space-y-1.5">
                      <p className="text-sm font-semibold text-slate-800">
                        No results matching &ldquo;{searchQuery}&rdquo;
                      </p>
                      <p className="text-xs text-slate-500">
                        Try searching with broader keywords like &ldquo;vpn&rdquo;,
                        &ldquo;password&rdquo;, or &ldquo;access&rdquo;.
                      </p>
                    </div>
                  )}
              </>
            )}
          </div>

          {/* Search Footer Hints */}
          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>Use ↑ ↓ to navigate · Enter to open</span>
            <span>ESC to close</span>
          </div>
        </DialogContent>
      </Dialog>

      {/* Restricted Request Access Notice Dialog */}
      <Dialog
        open={Boolean(lockedNoticeType)}
        onOpenChange={(open) => !open && setLockedNoticeType(null)}
      >
        <DialogContent className="max-w-md p-6 bg-white rounded-3xl border border-slate-200 shadow-2xl">
          <DialogHeader className="space-y-3">
            <div className="size-12 rounded-2xl bg-amber-50 text-amber-700 border border-amber-200/90 flex items-center justify-center shadow-xs">
              <Lock className="size-6 text-amber-600" />
            </div>
            <DialogTitle className="text-xl font-extrabold text-slate-900 tracking-tight">
              Restricted Service Request
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-600 leading-relaxed">
              <span className="font-semibold text-slate-900">
                {lockedNoticeType?.name}
              </span>{" "}
              is restricted to authorized personnel or specific user groups.
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200/80 text-xs text-amber-900 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-amber-800">
              <ShieldAlert className="size-4 text-amber-600 shrink-0" />
              <span>Permission Required</span>
            </div>
            <p className="text-amber-800/90 leading-relaxed">
              Your account does not currently have permissions to submit this
              type of request. If you require access to this service, please
              reach out to your department lead or Jira administrator.
            </p>
          </div>

          <DialogFooter className="flex flex-col sm:flex-row gap-2 pt-2">
            <Button
              type="button"
              variant="default"
              onClick={() => setLockedNoticeType(null)}
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer shadow-sm"
            >
              Understood
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 6. Enhanced Interactive Image Lightbox Modal */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex flex-col items-center justify-between p-3 sm:p-6 animate-in fade-in duration-200 select-none overflow-hidden"
          onClick={closeLightbox}
          onWheel={handleWheel}
        >
          {/* Top Header Bar */}
          <div
            className="w-full flex items-center justify-between text-white z-20 px-2 sm:px-4 py-2"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Title / Help Info */}
            <div className="flex items-center gap-3">
              <span className="text-xs sm:text-sm font-medium text-slate-300 bg-slate-800/80 px-3 py-1.5 rounded-full border border-slate-700/60 backdrop-blur-sm">
                Full-Resolution Preview
              </span>
              <span className="text-xs text-slate-400 hidden md:inline">
                Scroll to zoom · Drag to pan · Double-click to expand
              </span>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                render={
                  <a
                    href={lightboxImage}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800/90 hover:bg-slate-700 text-white text-xs font-semibold rounded-xl border border-slate-700 transition-all cursor-pointer shadow-md"
                title="Open original image in new tab"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Open Original</span>
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={closeLightbox}
                className="w-9 h-9 rounded-full bg-slate-800/90 hover:bg-slate-700 text-white flex items-center justify-center transition-all cursor-pointer border border-slate-700 shadow-md"
                aria-label="Close image preview"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>
          </div>

          {/* Central Image Canvas */}
          <div
            className="relative flex-1 w-full flex items-center justify-center overflow-hidden my-2 cursor-grab active:cursor-grabbing"
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                closeLightbox();
              }
            }}
          >
            <Image
              src={lightboxImage}
              alt="Full size preview"
              width={1920}
              height={1080}
              unoptimized
              priority
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transition: isDragging ? "none" : "transform 0.15s ease-out",
                maxHeight: zoom <= 1 ? "82vh" : "none",
                maxWidth: zoom <= 1 ? "92vw" : "none",
                width: "auto",
                height: "auto",
              }}
              className="object-contain rounded-lg shadow-2xl transition-shadow select-none pointer-events-auto"
              draggable={false}
              onDoubleClick={(e) => {
                e.stopPropagation();
                handleDoubleClick();
              }}
              onError={() => {
                if (lightboxFallback && lightboxImage !== lightboxFallback) {
                  setLightboxImage(lightboxFallback);
                  setLightboxFallback(null);
                }
              }}
            />
          </div>

          {/* Bottom Floating Controls Toolbar */}
          <div
            className="z-20 bg-slate-900/90 border border-slate-700/80 rounded-2xl shadow-2xl p-1.5 flex items-center gap-1 sm:gap-2 text-white backdrop-blur-md"
            onClick={(e) => e.stopPropagation()}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setZoom((z) => {
                  const newZ = Math.max(0.5, +(z - 0.25).toFixed(2));
                  if (newZ <= 1) setPan({ x: 0, y: 0 });
                  return newZ;
                });
              }}
              disabled={zoom <= 0.5}
              className="text-white hover:bg-slate-800 disabled:opacity-40 transition-colors cursor-pointer"
              title="Zoom Out (-)"
            >
              <ZoomOut className="w-4 h-4" />
            </Button>

            <span className="text-xs font-mono font-medium px-2 min-w-[54px] text-center text-slate-300">
              {Math.round(zoom * 100)}%
            </span>

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() =>
                setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))
              }
              disabled={zoom >= 4}
              className="text-white hover:bg-slate-800 disabled:opacity-40 transition-colors cursor-pointer"
              title="Zoom In (+)"
            >
              <ZoomIn className="w-4 h-4" />
            </Button>

            <div className="w-px h-5 bg-slate-700 mx-1" />

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="px-2.5 py-1.5 h-auto text-xs font-semibold text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer flex items-center gap-1.5"
              title="Fit to Screen (0)"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Fit</span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setZoom(2);
                setPan({ x: 0, y: 0 });
              }}
              className="px-2.5 py-1.5 h-auto text-xs font-semibold text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
              title="200% Zoom"
            >
              2x
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="text-white hover:bg-slate-800 transition-colors cursor-pointer"
              title="Reset Zoom"
            >
              <RotateCcw className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {/* 7. Footer */}
      <Footer />
    </div>
  );
}

export default function ArticleViewerPage() {
  return (
    <Suspense fallback={<ArticleSkeletonLoader />}>
      <ArticleViewerContent />
    </Suspense>
  );
}
