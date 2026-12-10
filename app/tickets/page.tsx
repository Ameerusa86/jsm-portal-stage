"use client";

import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  Suspense,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Plus,
  RefreshCw,
  Inbox,
  AlertCircle,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Loader2,
  CloudDownload,
} from "lucide-react";
import Link from "next/link";

import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { PaginatedTicketsResponse, TicketItem } from "@/types/jsm";

import { TicketsHeader } from "@/components/tickets/TicketsHeader";
import { TicketsStats } from "@/components/tickets/TicketsStats";
import {
  TicketsFilterBar,
  FilterState,
  ViewMode,
  SortOption,
} from "@/components/tickets/TicketsFilterBar";
import { TicketsGrid } from "@/components/tickets/TicketsGrid";
import { TicketsTable } from "@/components/tickets/TicketsTable";
import { TicketDetailDrawer } from "@/components/tickets/TicketDetailDrawer";
import { getStatusStyle } from "@/components/tickets/TicketBadge";
import { exportTicketsToCsv } from "@/components/tickets/TicketExport";
import { Card } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const VIEW_MODE_STORAGE_KEY = "jsm_tickets_view_mode";

function resolveInitialViewMode(urlView: string | null): ViewMode {
  if (urlView === "table" || urlView === "grid") {
    return urlView;
  }
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (saved === "table" || saved === "grid") {
      return saved;
    }
  }
  return "grid";
}

function getPriorityRank(name?: string): number {
  const p = (name || "").toLowerCase();
  if (p.includes("highest") || p.includes("critical") || p.includes("urgent")) {
    return 5;
  }
  if (p.includes("high")) return 4;
  if (p.includes("lowest")) return 1;
  if (p.includes("low")) return 2;
  return 3; // Medium / default
}

function compareText(a?: string | null, b?: string | null): number {
  return (a || "").localeCompare(b || "", undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function buildPageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  if (current > 3) {
    pages.push("ellipsis");
  }
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (current < total - 2) {
    pages.push("ellipsis");
  }
  pages.push(total);
  return pages;
}

function TicketsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // Tickets & server cursor pagination state
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [nextStartAt, setNextStartAt] = useState<number | null>(null);
  const [hasMoreFromServer, setHasMoreFromServer] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedExtraPagesRef = useRef(false);

  // Client pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Derive selected ticket key from URL with instant optimistic override (no setState-in-effect)
  const urlTicketKey = searchParams.get("id");
  const [optimisticTicket, setOptimisticTicket] = useState<{
    baseUrlKey: string | null;
    targetKey: string | null;
  } | null>(null);

  const selectedTicketKey =
    optimisticTicket && optimisticTicket.baseUrlKey === urlTicketKey
      ? optimisticTicket.targetKey
      : urlTicketKey;

  // Filter state
  const [filters, setFilters] = useState<FilterState>(() => ({
    searchQuery: searchParams.get("q") || "",
    statusCategory: searchParams.get("status") || "all",
    space: searchParams.get("space") || "all",
    requestType: searchParams.get("type") || "all",
    priority: searchParams.get("priority") || "all",
    dateRange: searchParams.get("date") || "all",
    sortBy: "created-desc",
    viewMode: resolveInitialViewMode(searchParams.get("view")),
    columnFilters: [],
  }));

  const [currentTime] = useState(() => Date.now());

  // Automatic live updating & continuous background synchronization
  useEffect(() => {
    let ignore = false;

    const fetchFirstPage = async (isInitial = false) => {
      try {
        const res = await fetch("/api/jsm/tickets?paginate=true&limit=100", {
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error("Failed to load your tickets from Jira");
        }
        const payload = (await res.json()) as
          | PaginatedTicketsResponse
          | TicketItem[];

        const pageTickets = Array.isArray(payload)
          ? payload
          : Array.isArray(payload.tickets)
          ? payload.tickets
          : [];

        if (!ignore) {
          setTickets((prev) => {
            if (!loadedExtraPagesRef.current || prev.length === 0) {
              return pageTickets;
            }
            // Preserve older loaded pages while updating any refreshed tickets from page 1
            const freshByKey = new Map(pageTickets.map((t) => [t.key, t]));
            const olderRemaining = prev.filter((t) => !freshByKey.has(t.key));
            return [...pageTickets, ...olderRemaining];
          });

          if (!Array.isArray(payload) && !loadedExtraPagesRef.current) {
            setNextPageToken(payload.nextPageToken || null);
            setNextStartAt(
              typeof payload.nextStartAt === "number"
                ? payload.nextStartAt
                : null
            );
            setHasMoreFromServer(Boolean(payload.hasMore));
          }
          setError(null);
        }
      } catch (err) {
        if (!ignore && isInitial) {
          const msg =
            err instanceof Error ? err.message : "Error loading tickets";
          setError(msg);
        }
      } finally {
        if (!ignore && isInitial) {
          setLoading(false);
        }
      }
    };

    void fetchFirstPage(true);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchFirstPage(false);
      }
    }, 25000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void fetchFirstPage(false);
      }
    };

    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    return () => {
      ignore = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
    };
  }, []);

  // Manual retry handler
  const handleRefresh = useCallback(async () => {
    try {
      const res = await fetch("/api/jsm/tickets?paginate=true&limit=100", {
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error("Failed to load your tickets from Jira");
      }
      const payload = (await res.json()) as PaginatedTicketsResponse;
      loadedExtraPagesRef.current = false;
      setTickets(Array.isArray(payload.tickets) ? payload.tickets : []);
      setNextPageToken(payload.nextPageToken || null);
      setNextStartAt(
        typeof payload.nextStartAt === "number" ? payload.nextStartAt : null
      );
      setHasMoreFromServer(Boolean(payload.hasMore));
      setError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error loading tickets";
      setError(msg);
    }
  }, []);

  // Load older tickets beyond the initial 100-ticket batch from Jira Cloud
  const handleLoadMoreFromJira = async () => {
    if (loadingMore || !hasMoreFromServer) return;
    setLoadingMore(true);

    try {
      const params = new URLSearchParams({
        paginate: "true",
        limit: "100",
      });
      if (nextPageToken) {
        params.set("nextPageToken", nextPageToken);
      } else if (nextStartAt !== null) {
        params.set("startAt", String(nextStartAt));
      }

      const res = await fetch(`/api/jsm/tickets?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error("Failed to load additional tickets from Jira.");
      }

      const payload = (await res.json()) as PaginatedTicketsResponse;
      const incoming = Array.isArray(payload.tickets) ? payload.tickets : [];

      loadedExtraPagesRef.current = true;
      let addedCount = 0;

      setTickets((prev) => {
        const seen = new Set(prev.map((t) => t.key));
        const uniqueIncoming = incoming.filter((t) => !seen.has(t.key));
        addedCount = uniqueIncoming.length;
        return [...prev, ...uniqueIncoming];
      });

      setNextPageToken(payload.nextPageToken || null);
      setNextStartAt(
        typeof payload.nextStartAt === "number" ? payload.nextStartAt : null
      );
      setHasMoreFromServer(Boolean(payload.hasMore) && incoming.length > 0);

      toast.success("Loaded More Tickets", {
        description:
          addedCount > 0
            ? `Fetched ${addedCount} additional request(s) from Jira.`
            : "All available requests have been loaded.",
      });
    } catch (err) {
      toast.error("Could Not Load More Tickets", {
        description:
          err instanceof Error ? err.message : "Error fetching next batch.",
      });
    } finally {
      setLoadingMore(false);
    }
  };

  // Filter mutation helper
  const handleFilterChange = <K extends keyof FilterState>(
    key: K,
    value: FilterState[K]
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    if (key === "viewMode" && typeof window !== "undefined") {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, String(value));
    }
    if (key !== "viewMode") {
      setCurrentPage(1);
    }
  };

  // Reset filters
  const handleResetFilters = () => {
    setFilters((prev) => ({
      searchQuery: "",
      statusCategory: "all",
      space: "all",
      requestType: "all",
      priority: "all",
      dateRange: "all",
      sortBy: "created-desc",
      viewMode: prev.viewMode,
      columnFilters: [],
    }));
    setCurrentPage(1);
  };

  // Available spaces derived from data
  const availableSpaces = useMemo(() => {
    const set = new Set<string>();
    tickets.forEach((t) => {
      const name = t.projectName || t.projectKey;
      if (name) set.add(name);
    });
    return Array.from(set).sort();
  }, [tickets]);

  // Available request types derived from data
  const availableRequestTypes = useMemo(() => {
    const set = new Set<string>();
    tickets.forEach((t) => {
      if (t.type) set.add(t.type);
    });
    return Array.from(set).sort();
  }, [tickets]);

  // Dynamic Multi-Filter & Sort Engine
  const filteredTickets = useMemo(() => {
    let result = [...tickets];

    // 1. Full text search
    if (filters.searchQuery.trim()) {
      const q = filters.searchQuery.toLowerCase().trim();
      result = result.filter((t) => {
        const keyMatch = (t.key || "").toLowerCase().includes(q);
        const summaryMatch = (t.summary || "").toLowerCase().includes(q);
        const clientMatch = (t.clientName || t.organization || "")
          .toLowerCase()
          .includes(q);
        const typeMatch = (t.type || "").toLowerCase().includes(q);
        const spaceMatch = (t.projectName || t.projectKey || "")
          .toLowerCase()
          .includes(q);
        const assigneeMatch = (t.assignee?.displayName || "")
          .toLowerCase()
          .includes(q);
        return (
          keyMatch ||
          summaryMatch ||
          clientMatch ||
          typeMatch ||
          spaceMatch ||
          assigneeMatch
        );
      });
    }

    // 2. Dynamic Column Filters (Chosen by User)
    if (filters.columnFilters.length > 0) {
      filters.columnFilters.forEach((cf) => {
        const val = cf.value.toLowerCase().trim();
        result = result.filter((t) => {
          if (cf.column === "client") {
            return (t.clientName || t.organization || "")
              .toLowerCase()
              .includes(val);
          }
          if (cf.column === "assignee") {
            return (t.assignee?.displayName || "").toLowerCase().includes(val);
          }
          if (cf.column === "reporter") {
            return (t.reporter?.displayName || "").toLowerCase().includes(val);
          }
          if (cf.column === "space") {
            return (
              (t.projectName || "").toLowerCase().includes(val) ||
              (t.projectKey || "").toLowerCase().includes(val)
            );
          }
          if (cf.column === "type") {
            return (t.type || "").toLowerCase().includes(val);
          }
          if (cf.column === "priority") {
            return (t.priority?.name || "").toLowerCase() === val;
          }
          if (cf.column === "status") {
            return (t.status || "").toLowerCase().includes(val);
          }
          if (cf.column === "key") {
            return (t.key || "").toLowerCase().includes(val);
          }
          if (cf.column === "summary") {
            return (t.summary || "").toLowerCase().includes(val);
          }
          return true;
        });
      });
    }

    // 3. Status Category filter
    if (filters.statusCategory !== "all") {
      result = result.filter((t) => {
        const style = getStatusStyle(t.status, t.statusCategory);
        if (filters.statusCategory === "in-progress") {
          return style.categoryKey === "indeterminate";
        }
        if (filters.statusCategory === "waiting-support") {
          return style.categoryKey === "new";
        }
        if (filters.statusCategory === "waiting-customer") {
          return style.categoryKey === "waiting-customer";
        }
        if (filters.statusCategory === "resolved") {
          return (
            style.categoryKey === "done" || style.categoryKey === "canceled"
          );
        }
        return true;
      });
    }

    // 4. Space / Department filter
    if (filters.space !== "all") {
      result = result.filter(
        (t) =>
          (t.projectName || "").toLowerCase() === filters.space.toLowerCase() ||
          (t.projectKey || "").toLowerCase() === filters.space.toLowerCase()
      );
    }

    // 5. Request Type filter
    if (filters.requestType !== "all") {
      result = result.filter(
        (t) => (t.type || "").toLowerCase() === filters.requestType.toLowerCase()
      );
    }

    // 6. Priority filter
    if (filters.priority !== "all") {
      result = result.filter((t) => {
        const p = (t.priority?.name || "").toLowerCase();
        if (filters.priority === "highest") {
          return (
            p.includes("highest") ||
            p.includes("critical") ||
            p.includes("urgent")
          );
        }
        if (filters.priority === "high") {
          return p.includes("high") && !p.includes("highest");
        }
        if (filters.priority === "medium") {
          return p.includes("medium");
        }
        if (filters.priority === "low") {
          return p.includes("low");
        }
        return true;
      });
    }

    // 7. Date Range filter
    if (filters.dateRange !== "all") {
      const now = currentTime;
      const oneDay = 24 * 3600 * 1000;

      result = result.filter((t) => {
        const d = new Date(t.created || t.updated || 0).getTime();
        if (isNaN(d)) return true;
        const diffDays = (now - d) / oneDay;

        if (filters.dateRange === "today") return diffDays <= 1;
        if (filters.dateRange === "7d") return diffDays <= 7;
        if (filters.dateRange === "30d") return diffDays <= 30;
        if (filters.dateRange === "90d") return diffDays <= 90;
        return true;
      });
    }

    // 8. Multi-directional Sorting (with natural numeric ordering for ticket keys)
    result.sort((a, b) => {
      const timeA = new Date(a.updated || a.created || 0).getTime();
      const timeB = new Date(b.updated || b.created || 0).getTime();
      const createA = new Date(a.created || 0).getTime();
      const createB = new Date(b.created || 0).getTime();

      switch (filters.sortBy) {
        case "created-desc":
          return createB - createA;
        case "created-asc":
          return createA - createB;
        case "updated-desc":
          return timeB - timeA;
        case "updated-asc":
          return timeA - timeB;
        case "key-asc":
          return compareText(a.key, b.key);
        case "key-desc":
          return compareText(b.key, a.key);
        case "summary-asc":
          return compareText(a.summary, b.summary);
        case "summary-desc":
          return compareText(b.summary, a.summary);
        case "client-asc":
          return compareText(
            a.clientName || a.organization || "\uffff",
            b.clientName || b.organization || "\uffff"
          );
        case "client-desc":
          return compareText(
            b.clientName || b.organization || "",
            a.clientName || a.organization || ""
          );
        case "space-asc":
          return compareText(
            a.projectName || a.projectKey,
            b.projectName || b.projectKey
          );
        case "space-desc":
          return compareText(
            b.projectName || b.projectKey,
            a.projectName || a.projectKey
          );
        case "status-asc":
          return compareText(a.status, b.status);
        case "status-desc":
          return compareText(b.status, a.status);
        case "assignee-asc":
          return compareText(
            a.assignee?.displayName || "\uffff",
            b.assignee?.displayName || "\uffff"
          );
        case "assignee-desc":
          return compareText(
            b.assignee?.displayName || "",
            a.assignee?.displayName || ""
          );
        case "priority-desc":
          return (
            getPriorityRank(b.priority?.name) -
            getPriorityRank(a.priority?.name)
          );
        case "priority-asc":
          return (
            getPriorityRank(a.priority?.name) -
            getPriorityRank(b.priority?.name)
          );
        default:
          return createB - createA;
      }
    });

    return result;
  }, [tickets, filters, currentTime]);

  // Client-side pagination slicing
  const totalPages = Math.max(1, Math.ceil(filteredTickets.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, filteredTickets.length);

  const paginatedTickets = useMemo(
    () => filteredTickets.slice(startIndex, endIndex),
    [filteredTickets, startIndex, endIndex]
  );

  const pageNumbers = useMemo(
    () => buildPageNumbers(safePage, totalPages),
    [safePage, totalPages]
  );

  // Drawer handlers
  const handleSelectTicket = (ticket: TicketItem) => {
    setOptimisticTicket({ baseUrlKey: urlTicketKey, targetKey: ticket.key });
    const params = new URLSearchParams(window.location.search);
    params.set("id", ticket.key);
    const qs = params.toString();
    router.replace(qs ? `/tickets?${qs}` : "/tickets", { scroll: false });
  };

  const handleCloseDrawer = () => {
    setOptimisticTicket({ baseUrlKey: urlTicketKey, targetKey: null });
    const params = new URLSearchParams(window.location.search);
    params.delete("id");
    const qs = params.toString();
    router.replace(qs ? `/tickets?${qs}` : "/tickets", { scroll: false });
  };

  const handleTicketStatusUpdated = (
    key: string,
    newStatus: string,
    cancellationRequested?: boolean
  ) => {
    setTickets((prev) =>
      prev.map((t) =>
        t.key === key
          ? {
              ...t,
              status: newStatus,
              statusCategory: cancellationRequested ? "indeterminate" : "done",
              updated: new Date().toISOString(),
            }
          : t
      )
    );
  };

  const handleExportCsv = () => {
    exportTicketsToCsv(
      filteredTickets,
      `tickets-export-${new Date().toISOString().slice(0, 10)}.csv`
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col antialiased selection:bg-blue-500 selection:text-white font-sans">
      {/* Global Header */}
      <Header />

      {/* Main Body Area: Full screen width */}
      <main className="grow w-full px-4 sm:px-6 lg:px-8 xl:px-10 2xl:px-12 py-6 sm:py-8">
        <div className="space-y-6 sm:space-y-8 w-full">
          {/* Page Top Header */}
          <TicketsHeader
            onExportCsv={handleExportCsv}
            totalCount={filteredTickets.length}
          />

          {/* Top KPI Statistics Cards */}
          <TicketsStats
            tickets={tickets}
            activeStatusFilter={filters.statusCategory}
            onSelectStatusFilter={(cat) =>
              handleFilterChange("statusCategory", cat)
            }
          />

          {/* Filter Bar with Dynamic Column Filter */}
          <TicketsFilterBar
            filters={filters}
            onChangeFilter={handleFilterChange}
            onResetFilters={handleResetFilters}
            availableSpaces={availableSpaces}
            availableRequestTypes={availableRequestTypes}
            totalResultsCount={filteredTickets.length}
            allTickets={tickets}
          />

          {/* Tickets Content View */}
          {loading ? (
            <div className="py-24 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center mx-auto">
                <RefreshCw className="w-6 h-6 animate-spin text-blue-600" />
              </div>
              <p className="text-sm font-bold text-slate-800">
                Loading your tickets...
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Fetching current status, client information, and SLA metrics from
                Jira Cloud.
              </p>
            </div>
          ) : error ? (
            <Card className="p-8 bg-destructive/10 border-destructive/20 text-center space-y-3 max-w-lg mx-auto">
              <AlertCircle className="size-10 text-destructive mx-auto" />
              <h3 className="text-base font-bold text-foreground">
                Could not load requests
              </h3>
              <p className="text-xs text-destructive/80">{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRefresh}
                className="cursor-pointer gap-1.5 mx-auto"
              >
                <RefreshCw className="size-3.5" />
                <span>Retry</span>
              </Button>
            </Card>
          ) : filteredTickets.length === 0 ? (
            <Card className="py-20 text-center space-y-4 bg-white rounded-3xl border border-slate-200/80 p-8 shadow-xs">
              <div className="size-16 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-slate-400">
                <Inbox className="size-8" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-bold text-foreground">
                  No matching requests found
                </h3>
                <p className="text-xs text-muted-foreground max-w-md mx-auto mt-1">
                  We couldn&rsquo;t find any tickets matching your selected
                  criteria. Try adjusting your column filter or resetting all
                  filters.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleResetFilters}
                  className="cursor-pointer gap-1.5"
                >
                  <RotateCcw className="size-3.5" />
                  <span>Reset Filters</span>
                </Button>
                {hasMoreFromServer && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={loadingMore}
                    onClick={handleLoadMoreFromJira}
                    className="cursor-pointer gap-1.5"
                  >
                    {loadingMore ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <CloudDownload className="size-3.5" />
                    )}
                    <span>Search Older Tickets in Jira</span>
                  </Button>
                )}
                <Link
                  href="/"
                  className={cn(
                    buttonVariants({ variant: "default", size: "sm" }),
                    "cursor-pointer gap-1.5 shadow-sm"
                  )}
                >
                  <Plus className="size-4" />
                  <span>Submit New Request</span>
                </Link>
              </div>
            </Card>
          ) : (
            <div className="space-y-4">
              {filters.viewMode === "grid" && (
                <TicketsGrid
                  tickets={paginatedTickets}
                  onSelectTicket={handleSelectTicket}
                  selectedTicketKey={selectedTicketKey}
                />
              )}

              {filters.viewMode === "table" && (
                <TicketsTable
                  tickets={paginatedTickets}
                  onSelectTicket={handleSelectTicket}
                  selectedTicketKey={selectedTicketKey}
                  sortBy={filters.sortBy}
                  onSortChange={(nextSort: SortOption) =>
                    handleFilterChange("sortBy", nextSort)
                  }
                />
              )}

              {/* Pagination & "Load Older Tickets from Jira" Bar */}
              {(totalPages > 1 ||
                filteredTickets.length > 12 ||
                hasMoreFromServer) && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white px-4 py-3 rounded-2xl border border-slate-200/90 shadow-xs text-xs">
                  <div className="flex flex-wrap items-center gap-3 text-slate-600">
                    <span>
                      Showing{" "}
                      <strong className="text-slate-900 font-semibold">
                        {startIndex + 1}–{endIndex}
                      </strong>{" "}
                      of{" "}
                      <strong className="text-slate-900 font-semibold">
                        {filteredTickets.length}
                        {hasMoreFromServer ? "+" : ""}
                      </strong>{" "}
                      {filteredTickets.length === 1 ? "request" : "requests"}
                    </span>

                    <div className="flex items-center gap-1.5">
                      <span className="text-slate-400">Per page:</span>
                      <select
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value));
                          setCurrentPage(1);
                        }}
                        aria-label="Tickets per page"
                        className="h-7 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-700 focus:outline-none focus:border-blue-500 cursor-pointer"
                      >
                        <option value={12}>12</option>
                        <option value={25}>25</option>
                        <option value={50}>50</option>
                        <option value={100}>100</option>
                      </select>
                    </div>

                    {hasMoreFromServer && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loadingMore}
                        onClick={handleLoadMoreFromJira}
                        className="h-7 px-2.5 text-xs font-semibold rounded-lg gap-1.5 border-blue-200 bg-blue-50/60 text-blue-700 hover:bg-blue-100/70 cursor-pointer"
                      >
                        {loadingMore ? (
                          <>
                            <Loader2 className="size-3.5 animate-spin" />
                            <span>Loading from Jira...</span>
                          </>
                        ) : (
                          <>
                            <CloudDownload className="size-3.5" />
                            <span>Load Older Tickets</span>
                          </>
                        )}
                      </Button>
                    )}
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center gap-1 self-end sm:self-auto">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={safePage <= 1}
                        onClick={() =>
                          setCurrentPage((p) => Math.max(1, p - 1))
                        }
                        className="h-8 px-2.5 text-xs rounded-xl gap-1 cursor-pointer"
                      >
                        <ChevronLeft className="size-3.5" />
                        <span>Prev</span>
                      </Button>

                      {pageNumbers.map((item, idx) =>
                        item === "ellipsis" ? (
                          <span
                            key={`ellipsis-${idx}`}
                            className="px-1.5 text-slate-400 select-none"
                          >
                            …
                          </span>
                        ) : (
                          <Button
                            key={item}
                            type="button"
                            variant={item === safePage ? "default" : "ghost"}
                            size="sm"
                            onClick={() => setCurrentPage(item)}
                            className={cn(
                              "h-8 min-w-8 px-2 text-xs font-semibold rounded-xl cursor-pointer",
                              item === safePage
                                ? "bg-blue-600 text-white shadow-2xs"
                                : "text-slate-600 hover:bg-slate-100"
                            )}
                          >
                            {item}
                          </Button>
                        )
                      )}

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={safePage >= totalPages}
                        onClick={() =>
                          setCurrentPage((p) => Math.min(totalPages, p + 1))
                        }
                        className="h-8 px-2.5 text-xs rounded-xl gap-1 cursor-pointer"
                      >
                        <span>Next</span>
                        <ChevronRight className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Global Footer */}
      <Footer />

      {/* Slide-over Ticket Details Drawer */}
      <TicketDetailDrawer
        ticketKey={selectedTicketKey}
        onClose={handleCloseDrawer}
        onTicketUpdated={handleTicketStatusUpdated}
      />
    </div>
  );
}

export default function TicketsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center">
          <div className="w-8 h-8 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
        </div>
      }
    >
      <TicketsContent />
    </Suspense>
  );
}
