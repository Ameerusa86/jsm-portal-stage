"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  FileText,
  Search,
  ArrowLeft,
  Layers,
  FolderTree,
  ChevronDown,
  ChevronsUpDown,
  Zap,
  AlertCircle,
  Sparkles,
  Check,
  X,
  LayoutGrid,
  List,
} from "lucide-react";
import { CategoryTabs } from "@/components/CategoryTabs";
import { ServiceCard } from "@/components/ServiceCard";
import { GroupCard, getGroupTheme } from "@/components/home/GroupCard";
import { JsmSpace, KnowledgeBaseArticle, RequestTypeWithGroup, ProjectGroupSection, CatalogGroup } from "@/types/jsm";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface CatalogBrowserProps {
  spaceParamId?: string | null;
  spaceCategoryParam?: string | null;
  spaces: JsmSpace[];
  spacesLoading?: boolean;
  requestTypesLoading: boolean;
  totalRequestTypesCount?: number;
  filteredTypes: RequestTypeWithGroup[];
  availableBoards: string[];
  categoriesWithCounts: { name: string; count: number }[];
  projectSections?: ProjectGroupSection[];
  groupedRequests: Record<string, RequestTypeWithGroup[]>;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  localSearchQuery: string;
  setLocalSearchQuery: (query: string) => void;
  boardFilter: string;
  setBoardFilter: (board: string) => void;
  selectedCategory: string;
  setSelectedCategory: (cat: string) => void;
  viewMode: "grid" | "list";
  setViewMode: (mode: "grid" | "list") => void;
  handleSelectType: (type: RequestTypeWithGroup) => void;
  kbResults: KnowledgeBaseArticle[];
  kbLoading: boolean;
  onBackToSpaces?: () => void;
}

export const CatalogBrowser: React.FC<CatalogBrowserProps> = ({
  spaceParamId,
  spaceCategoryParam,
  spaces,
  requestTypesLoading,
  filteredTypes,
  availableBoards,
  categoriesWithCounts,
  projectSections,
  groupedRequests,
  searchQuery,
  setSearchQuery,
  localSearchQuery,
  setLocalSearchQuery,
  boardFilter,
  setBoardFilter,
  selectedCategory,
  setSelectedCategory,
  viewMode,
  setViewMode,
  handleSelectType,
  kbResults,
  kbLoading,
}) => {
  const currentSpace = React.useMemo(() => {
    if (!spaceParamId || spaceParamId === "all") return null;
    return spaces.find((s) => String(s.id) === String(spaceParamId)) || null;
  }, [spaceParamId, spaces]);

  const isITSection = spaceCategoryParam && spaceParamId === "all";

  const [viewGrouping, setViewGrouping] = React.useState<"groups" | "all">("groups");
  const [groupSelection, setGroupSelection] = React.useState(() => ({
    selectedCategory,
    spaceParamId,
    spaceCategoryParam,
    boardFilter,
    groupKey: null as string | null,
  }));

  if (
    groupSelection.selectedCategory !== selectedCategory ||
    groupSelection.spaceParamId !== spaceParamId ||
    groupSelection.spaceCategoryParam !== spaceCategoryParam ||
    groupSelection.boardFilter !== boardFilter
  ) {
    setGroupSelection({
      selectedCategory,
      spaceParamId,
      spaceCategoryParam,
      boardFilter,
      groupKey: null,
    });
  }

  const selectedGroup = groupSelection.groupKey;
  const setSelectedGroup = (groupKey: string | null) => {
    setGroupSelection({
      selectedCategory,
      spaceParamId,
      spaceCategoryParam,
      boardFilter,
      groupKey,
    });
  };

  const isIT = Boolean(
    isITSection ||
      currentSpace?.projectKey === "IT" ||
      currentSpace?.projectKey === "ITSD" ||
      currentSpace?.projectName?.toLowerCase().includes("information technology") ||
      (currentSpace?.category && currentSpace.category.toLowerCase().includes("information technology"))
  );

  // Collapsed state for project boards (map of serviceDeskId => isCollapsed)
  const [collapsedProjects, setCollapsedProjects] = React.useState<Record<string, boolean>>({});

  // Collapsed state for individual groups in 'all' view mode
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});

  const toggleProjectCollapse = (projectId: string) => {
    setCollapsedProjects((prev) => ({
      ...prev,
      [projectId]: !prev[projectId],
    }));
  };

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const getPillarCount = (pillarName: string) => {
    const found = categoriesWithCounts.find(
      (c) => c.name.toLowerCase() === pillarName.toLowerCase()
    );
    return found ? found.count : 0;
  };

  // Guaranteed projectSections grouped strictly by service desk / board
  const effectiveProjectSections = React.useMemo<ProjectGroupSection[]>(() => {
    if (projectSections && projectSections.length > 0) {
      return projectSections;
    }
    const projectMap = new Map<string, ProjectGroupSection>();
    for (const rt of filteredTypes) {
      const sdId = rt.serviceDeskId ? String(rt.serviceDeskId) : "general";
      const space = spaces.find((s) => String(s.id) === sdId);
      const projectName = rt.spaceName || space?.projectName || currentSpace?.projectName || "General Service Desk";
      const projectKey = rt.spaceKey || (space?.projectKey as string | undefined);
      const groupName = rt.portalGroup || rt.group || "General Requests";
      const groupKey = `${sdId}__${groupName}`;

      if (!projectMap.has(sdId)) {
        projectMap.set(sdId, {
          serviceDeskId: sdId,
          projectName,
          projectKey,
          category: space?.category,
          groups: [],
        });
      }

      const p = projectMap.get(sdId)!;
      let g = p.groups.find((grp) => grp.groupKey === groupKey);
      if (!g) {
        g = {
          groupKey,
          groupName,
          serviceDeskId: sdId,
          spaceName: projectName,
          spaceKey: projectKey,
          requestTypes: [],
        };
        p.groups.push(g);
      }
      g.requestTypes.push(rt);
    }
    return Array.from(projectMap.values());
  }, [projectSections, filteredTypes, spaces, currentSpace]);

  // Derived state to check if all projects are collapsed
  const areAllProjectsCollapsed = React.useMemo(() => {
    if (effectiveProjectSections.length === 0) return false;
    return effectiveProjectSections.every((p) => Boolean(collapsedProjects[p.serviceDeskId]));
  }, [effectiveProjectSections, collapsedProjects]);

  const toggleAllProjects = () => {
    if (areAllProjectsCollapsed) {
      setCollapsedProjects({});
    } else {
      const next: Record<string, boolean> = {};
      for (const p of effectiveProjectSections) {
        next[p.serviceDeskId] = true;
      }
      setCollapsedProjects(next);
    }
  };

  // Flattened list of all groups across projects for instant lookup
  const allGroups = React.useMemo<CatalogGroup[]>(() => {
    return effectiveProjectSections.flatMap((p) => p.groups);
  }, [effectiveProjectSections]);

  const totalGroupsCount = allGroups.length;

  const activeGroup = React.useMemo(() => {
    if (!selectedGroup) return null;
    return allGroups.find((g) => g.groupKey === selectedGroup) || null;
  }, [allGroups, selectedGroup]);

  return (
    <div className="space-y-6 w-full">
      {/* 4 Interactive Solution Pillar Cards for Technology Solutions */}
      {isIT && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {[
            {
              name: "Work Orders",
              label: "Work Orders",
              icon: FileText,
              count: getPillarCount("Work Orders"),
              desc: "Accounts, hardware, VPN, onboarding & winddowns",
              gradient: "from-blue-500 to-indigo-600",
              activeBorder: "border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/40 shadow-xs",
              badgeBg: "bg-blue-50 text-blue-700 border-blue-200/80",
              activeText: "text-blue-700",
            },
            {
              name: "Problems",
              label: "Problems",
              icon: AlertCircle,
              count: getPillarCount("Problems"),
              desc: "Incidents, outages, broken gear & technical issues",
              gradient: "from-rose-500 to-orange-500",
              activeBorder: "border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/40 shadow-xs",
              badgeBg: "bg-rose-50 text-rose-700 border-rose-200/80",
              activeText: "text-rose-700",
            },
            {
              name: "Automations and Reports",
              label: "Automations & Reports",
              icon: Zap,
              count: getPillarCount("Automations and Reports"),
              desc: "Workflows, scripts, PowerBI dashboards & ETL",
              gradient: "from-emerald-500 to-teal-600",
              activeBorder: "border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/40 shadow-xs",
              badgeBg: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
              activeText: "text-emerald-700",
            },
            {
              name: "Suggestions",
              label: "Suggestions",
              icon: Sparkles,
              count: getPillarCount("Suggestions"),
              desc: "Feature ideas, system improvements & feedback",
              gradient: "from-purple-500 to-fuchsia-600",
              activeBorder: "border-purple-500 ring-2 ring-purple-500/20 bg-purple-50/40 shadow-xs",
              badgeBg: "bg-purple-50 text-purple-700 border-purple-200/80",
              activeText: "text-purple-700",
            },
          ].map((pillar) => {
            const isActive = selectedCategory.toLowerCase() === pillar.name.toLowerCase();
            const Icon = pillar.icon;

            return (
              <div
                key={pillar.name}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (isActive) {
                    setSelectedCategory("all");
                  } else {
                    setSelectedCategory(pillar.name);
                  }
                  setSelectedGroup(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (isActive) {
                      setSelectedCategory("all");
                    } else {
                      setSelectedCategory(pillar.name);
                    }
                    setSelectedGroup(null);
                  }
                }}
                className={cn(
                  "relative text-left p-4 rounded-2xl border transition-all cursor-pointer group flex items-start gap-3.5 select-none",
                  isActive
                    ? pillar.activeBorder
                    : "bg-white hover:bg-slate-50/70 border-slate-200/90 hover:border-slate-300 shadow-2xs hover:shadow-xs"
                )}
              >
                <div
                  className={cn(
                    "size-10 rounded-xl bg-gradient-to-br flex items-center justify-center text-white shadow-xs shrink-0 group-hover:scale-105 transition-transform",
                    pillar.gradient
                  )}
                >
                  <Icon className="size-5" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4
                      className={cn(
                        "text-sm sm:text-base font-extrabold tracking-tight truncate transition-colors",
                        isActive ? pillar.activeText : "text-slate-900 group-hover:text-blue-600"
                      )}
                    >
                      {pillar.label}
                    </h4>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isActive && (
                        <span className="size-5 rounded-full bg-slate-900 text-white flex items-center justify-center">
                          <Check className="size-3" />
                        </span>
                      )}
                      <Badge
                        variant="outline"
                        className={cn("text-[11px] font-semibold px-2 py-0.5 h-auto rounded-full", pillar.badgeBg)}
                      >
                        {pillar.count}
                      </Badge>
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-1 leading-relaxed">
                    {pillar.desc}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* UNIFIED FILTER & VIEW CONTROLS BAR */}
      <div className="space-y-3">
        {!isIT && (
          <CategoryTabs
            categories={categoriesWithCounts}
            selectedCategory={selectedCategory}
            onSelectCategory={(category) => {
              setSelectedCategory(category);
              setSelectedGroup(null);
              setLocalSearchQuery("");
              setSearchQuery("");
            }}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewGrouping={viewGrouping}
            onViewGroupingChange={(mode) => {
              setViewGrouping(mode);
              if (mode === "all") setSelectedGroup(null);
            }}
          />
        )}

        {(isIT || availableBoards.length > 1 || (!requestTypesLoading && !searchQuery && !localSearchQuery && !selectedGroup && effectiveProjectSections.length > 1)) && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Left: Active Summary / Board Filter / Reset Pillar */}
            <div className="flex flex-wrap items-center gap-2.5">
              {isIT && !requestTypesLoading && !searchQuery && !localSearchQuery && !selectedGroup && (
                <div className="flex items-center gap-2">
                  <Badge
                    variant="secondary"
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white text-slate-700 border border-slate-200/90 shadow-2xs h-auto"
                  >
                    {viewGrouping === "groups"
                      ? `${totalGroupsCount} ${totalGroupsCount === 1 ? "group" : "groups"}`
                      : `${filteredTypes.length} ${filteredTypes.length === 1 ? "service" : "services"}`}
                  </Badge>
                </div>
              )}

              {isIT && selectedCategory !== "all" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSelectedCategory("all");
                    setSelectedGroup(null);
                  }}
                  className="h-8 px-2.5 rounded-lg text-xs font-semibold text-blue-600 hover:text-blue-700 bg-blue-50/70 hover:bg-blue-100/70 border-blue-200 cursor-pointer gap-1"
                >
                  <X className="size-3.5" />
                  <span>Show all IT services</span>
                </Button>
              )}

              {availableBoards.length > 1 && (
                <select
                  aria-label="Filter by Service Board"
                  value={boardFilter}
                  onChange={(e) => setBoardFilter(e.target.value)}
                  className="h-9 px-3 py-1.5 bg-white border border-slate-200/90 rounded-xl text-xs font-semibold text-slate-700 focus:outline-hidden focus:ring-2 focus:ring-blue-500 shadow-2xs cursor-pointer"
                >
                  <option value="all">All Service Boards ({availableBoards.length})</option>
                  {availableBoards.map((board) => (
                    <option key={board} value={board}>
                      {board}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Right: Collapse All + Grouping & View Toggles */}
            <div className="flex items-center gap-2 shrink-0 ml-auto flex-wrap">
              {!requestTypesLoading && !searchQuery && !localSearchQuery && !selectedGroup && effectiveProjectSections.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={toggleAllProjects}
                  className="cursor-pointer text-xs font-semibold text-slate-700 hover:text-slate-900 bg-white hover:bg-slate-50 border-slate-200/90 rounded-xl h-9 px-3 gap-1.5 shadow-2xs"
                >
                  <ChevronsUpDown className="size-3.5 text-slate-500" />
                  <span>{areAllProjectsCollapsed ? "Expand Boards" : "Collapse Boards"}</span>
                </Button>
              )}

              {isIT && (
                <>
                  <div className="inline-flex items-center p-1 bg-white border border-slate-200/90 rounded-xl shadow-2xs gap-0.5">
                    <Button
                      type="button"
                      variant={viewGrouping === "groups" ? "secondary" : "ghost"}
                      size="sm"
                      onClick={() => setViewGrouping("groups")}
                      title="Show requests organized by group"
                      className={cn(
                        "cursor-pointer text-xs font-semibold gap-1.5 h-7 px-2.5 rounded-lg",
                        viewGrouping === "groups" && "bg-slate-100 text-blue-600 shadow-2xs font-bold"
                      )}
                    >
                      <FolderTree className="size-3.5" />
                      <span>By Group</span>
                    </Button>
                    <Button
                      type="button"
                      variant={viewGrouping === "all" ? "secondary" : "ghost"}
                      size="sm"
                      onClick={() => {
                        setViewGrouping("all");
                        setSelectedGroup(null);
                      }}
                      title="List all request cards directly"
                      className={cn(
                        "cursor-pointer text-xs font-semibold gap-1.5 h-7 px-2.5 rounded-lg",
                        viewGrouping === "all" && "bg-slate-100 text-blue-600 shadow-2xs font-bold"
                      )}
                    >
                      <Layers className="size-3.5" />
                      <span>All Cards</span>
                    </Button>
                  </div>

                  <div className="inline-flex items-center p-1 bg-white border border-slate-200/90 rounded-xl shadow-2xs">
                    <Button
                      type="button"
                      variant={viewMode === "grid" ? "secondary" : "ghost"}
                      size="icon-xs"
                      onClick={() => setViewMode("grid")}
                      title="Grid View"
                      className={cn(
                        "cursor-pointer",
                        viewMode === "grid" && "bg-slate-100 text-blue-600 shadow-xs"
                      )}
                    >
                      <LayoutGrid className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant={viewMode === "list" ? "secondary" : "ghost"}
                      size="icon-xs"
                      onClick={() => setViewMode("list")}
                      title="List View"
                      className={cn(
                        "cursor-pointer",
                        viewMode === "list" && "bg-slate-100 text-blue-600 shadow-xs"
                      )}
                    >
                      <List className="size-3.5" />
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* SERVICE REQUESTS CATALOG / SEARCH RESULTS */}
      {requestTypesLoading ? (
        /* Loading Skeleton Grid */
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-5">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
            <Card
              key={i}
              className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs animate-pulse flex flex-col justify-between min-h-[155px]"
            >
              <div className="flex items-start justify-between mb-4">
                <div className="size-11 rounded-xl bg-slate-100" />
                <div className="w-16 h-5 bg-slate-100 rounded-full" />
              </div>
              <div className="space-y-2 mt-auto">
                <div className="w-full h-4.5 bg-slate-100 rounded" />
                <div className="w-2/3 h-4 bg-slate-100/70 rounded" />
              </div>
            </Card>
          ))}
        </div>
      ) : (
        /* Results View (Catalog or Search Results) */
        <div className="space-y-8">
          {/* Knowledge Base Results (Only show when searching) */}
          {searchQuery && (kbResults.length > 0 || kbLoading) && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 border-b border-indigo-200/80 pb-3">
                <div className="size-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                  <FileText className="size-3.5" />
                </div>
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                  Suggested Solutions
                </h2>
                {kbLoading && (
                  <div className="size-4 rounded-full border-2 border-indigo-200 border-t-indigo-600 animate-spin ml-2" />
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5">
                {kbResults.map((article) => {
                  const href =
                    article.portalUrl || article.content?.iframeSrc || "#";
                  return (
                    <Card
                      key={String(
                        article.id || article.portalUrl || article.title
                      )}
                      render={
                        href.startsWith("/") ? (
                          <Link href={href} />
                        ) : (
                          <a href={href} />
                        )
                      }
                      className="group bg-white hover:bg-slate-50/80 rounded-2xl border border-slate-200/80 hover:border-indigo-400 p-5 transition-all shadow-xs hover:shadow-md cursor-pointer h-full flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h4 className="font-bold text-slate-900 group-hover:text-blue-600 transition-colors line-clamp-2 text-sm sm:text-base">
                            {article.title}
                          </h4>
                          <ArrowRight className="size-4 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all shrink-0 mt-0.5" />
                        </div>
                        {article.excerpt && (
                          <p className="text-xs sm:text-sm text-slate-500 mt-2 line-clamp-2 leading-relaxed">
                            {article.excerpt.replace(/<[^>]+>/g, "")}
                          </p>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          )}

          {/* No Results Fallback */}
          {filteredTypes.length === 0 &&
            (!kbResults || kbResults.length === 0) &&
            !kbLoading &&
            searchQuery && (
              <Card className="text-center py-16 bg-white rounded-2xl border border-slate-200/80 p-8 shadow-xs max-w-xl mx-auto space-y-3">
                <div className="size-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                  <Search className="size-6" />
                </div>
                <h3 className="text-base sm:text-lg font-semibold text-slate-800">
                  No matching services found
                </h3>
                <p className="text-xs sm:text-sm text-slate-500 leading-relaxed">
                  No service request matched &ldquo;{searchQuery}&rdquo;. Try another keyword or reset filters.
                </p>
                <div className="pt-2">
                  <Button
                    onClick={() => {
                      setSearchQuery("");
                      setLocalSearchQuery("");
                      setSelectedCategory("all");
                    }}
                    variant="default"
                    size="sm"
                    className="cursor-pointer shadow-xs"
                  >
                    Reset Filters
                  </Button>
                </div>
              </Card>
            )}

          {/* Active Search Results: Show directly */}
          {filteredTypes.length > 0 && (searchQuery || localSearchQuery) && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 border-b border-slate-200/80 pb-3">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                  Search Results
                </h2>
                <Badge
                  variant="secondary"
                  className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 h-auto"
                >
                  {filteredTypes.length}
                </Badge>
              </div>

              {viewMode === "list" ? (
                <div className="flex flex-col gap-2.5 w-full">
                  {filteredTypes.map((rt) => {
                    const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                    const boardName = rt.spaceName || space?.projectName;
                    return (
                      <ServiceCard
                        key={rt.id}
                        requestType={rt}
                        boardName={boardName}
                        isIT={Boolean(isITSection)}
                        onClick={() => handleSelectType(rt)}
                        variant="list"
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-5 w-full">
                  {filteredTypes.map((rt) => {
                    const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                    const boardName = rt.spaceName || space?.projectName;
                    return (
                      <ServiceCard
                        key={rt.id}
                        requestType={rt}
                        boardName={boardName}
                        isIT={Boolean(isITSection)}
                        onClick={() => handleSelectType(rt)}
                        variant="grid"
                      />
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* MODE 1: Show Per Group (Grouped Mode, not searching) */}
          {filteredTypes.length > 0 && !searchQuery && !localSearchQuery && viewGrouping === "groups" && (
            <>
              {/* SUBCASE A: Group Cards Grid */}
              {!selectedGroup ? (
                <div className="space-y-6">
                  {effectiveProjectSections.map((project) => {
                    if (project.groups.length === 0) return null;

                    const isCollapsed = Boolean(collapsedProjects[project.serviceDeskId]);
                    const totalRequestsInProject = project.groups.reduce(
                      (sum, g) => sum + g.requestTypes.length,
                      0
                    );
                    const showBoardWrapper = effectiveProjectSections.length > 1;

                    const renderGroups = () =>
                      viewMode === "list" ? (
                        <div className="flex flex-col gap-2.5 w-full animate-in fade-in-50 duration-200">
                          {project.groups.map((group) => (
                            <GroupCard
                              key={group.groupKey}
                              groupName={group.groupName}
                              requestTypes={group.requestTypes}
                              spaceName={project.projectName}
                              variant="list"
                              onClick={() => setSelectedGroup(group.groupKey)}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-5 w-full animate-in fade-in-50 duration-200">
                          {project.groups.map((group) => (
                            <GroupCard
                              key={group.groupKey}
                              groupName={group.groupName}
                              requestTypes={group.requestTypes}
                              spaceName={project.projectName}
                              variant="grid"
                              onClick={() => setSelectedGroup(group.groupKey)}
                            />
                          ))}
                        </div>
                      );

                    if (!showBoardWrapper) {
                      return (
                        <div key={project.serviceDeskId} className="w-full">
                          {renderGroups()}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={project.serviceDeskId}
                        className="space-y-4 bg-white/70 rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-2xs transition-all"
                      >
                        {/* Collapsible Project Section Header */}
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => toggleProjectCollapse(project.serviceDeskId)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleProjectCollapse(project.serviceDeskId);
                            }
                          }}
                          className="flex items-center justify-between gap-2 cursor-pointer select-none group/hdr -mx-2 px-2 py-1 rounded-xl hover:bg-slate-100/70 transition-colors"
                        >
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <div className="size-7 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover/hdr:bg-blue-600 transition-colors">
                              <Layers className="size-3.5 text-blue-400 group-hover/hdr:text-white transition-colors" />
                            </div>
                            <h3 className="text-base font-extrabold text-slate-900 tracking-tight group-hover/hdr:text-blue-600 transition-colors">
                              {project.projectName}
                            </h3>
                            {project.projectKey && (
                              <Badge
                                variant="outline"
                                className="text-[11px] font-mono font-semibold bg-white text-slate-600 border-slate-200"
                              >
                                {project.projectKey}
                              </Badge>
                            )}
                            <Badge
                              variant="secondary"
                              className="text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 h-auto"
                            >
                              {project.groups.length} {project.groups.length === 1 ? "group" : "groups"} · {totalRequestsInProject} {totalRequestsInProject === 1 ? "service" : "services"}
                            </Badge>
                          </div>

                          <div className="size-7 rounded-lg bg-white border border-slate-200/90 flex items-center justify-center text-slate-500 group-hover/hdr:border-slate-300 group-hover/hdr:text-slate-700 shrink-0">
                            <ChevronDown
                              className={cn(
                                "size-4 transition-transform duration-200",
                                isCollapsed && "-rotate-90 text-slate-400"
                              )}
                            />
                          </div>
                        </div>

                        {!isCollapsed && renderGroups()}
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* SUBCASE B: Selected Group Drilled-Down View */
                (() => {
                  const activeGroupTypes = activeGroup ? activeGroup.requestTypes : (groupedRequests[selectedGroup] || []);
                  const activeGroupName = activeGroup?.groupName || selectedGroup.split("__").pop() || selectedGroup;
                  const activeSpaceName = activeGroup?.spaceName || currentSpace?.projectName || activeGroupTypes[0]?.spaceName;
                  const theme = getGroupTheme(activeGroupName);
                  const GroupIcon = theme.icon;

                  return (
                    <div className="space-y-5">
                      {/* Compact Single-Row Group Header */}
                      <div className="bg-white rounded-2xl border border-slate-200/90 px-4 sm:px-5 py-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedGroup(null)}
                            className="cursor-pointer text-xs font-semibold text-slate-700 hover:text-blue-600 bg-slate-50 hover:bg-blue-50/60 border-slate-200/90 rounded-xl h-8 px-2.5 gap-1 shrink-0"
                          >
                            <ArrowLeft className="size-3.5" />
                            <span>Groups</span>
                          </Button>

                          <div
                            className={cn(
                              "size-9 rounded-xl flex items-center justify-center shrink-0 shadow-2xs",
                              theme.bg
                            )}
                          >
                            <GroupIcon className="size-4.5 text-white" />
                          </div>

                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight truncate">
                              {activeGroupName}
                            </h2>
                            <Badge
                              variant="outline"
                              className={cn(
                                "px-2.5 py-0.5 rounded-full text-xs font-semibold",
                                theme.badgeBg
                              )}
                            >
                              {activeGroupTypes.length} {activeGroupTypes.length === 1 ? "service" : "services"}
                            </Badge>
                            {activeSpaceName && !currentSpace && (
                              <Badge
                                variant="secondary"
                                className="text-slate-600 bg-slate-100 border border-slate-200/80 rounded-full px-2.5 py-0.5 text-xs font-medium"
                              >
                                {activeSpaceName}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Request Type Cards */}
                      {viewMode === "list" ? (
                        <div className="flex flex-col gap-2.5 w-full">
                          {activeGroupTypes.map((rt) => {
                            const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                            const boardName = rt.spaceName || space?.projectName;
                            return (
                              <ServiceCard
                                key={rt.id}
                                requestType={rt}
                                boardName={boardName}
                                isIT={Boolean(isITSection)}
                                onClick={() => handleSelectType(rt)}
                                variant="list"
                              />
                            );
                          })}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-5 w-full">
                          {activeGroupTypes.map((rt) => {
                            const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                            const boardName = rt.spaceName || space?.projectName;
                            return (
                              <ServiceCard
                                key={rt.id}
                                requestType={rt}
                                boardName={boardName}
                                isIT={Boolean(isITSection)}
                                onClick={() => handleSelectType(rt)}
                                variant="grid"
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
            </>
          )}

          {/* MODE 2: Show All Cards Grouped Sections */}
          {filteredTypes.length > 0 && !searchQuery && !localSearchQuery && viewGrouping === "all" && (
            <div className="space-y-6">
              {effectiveProjectSections.map((project) => {
                if (project.groups.length === 0) return null;

                const isProjectCollapsed = Boolean(collapsedProjects[project.serviceDeskId]);
                const totalRequestsInProject = project.groups.reduce(
                  (sum, g) => sum + g.requestTypes.length,
                  0
                );
                const showBoardWrapper = effectiveProjectSections.length > 1;

                const renderProjectGroups = () => (
                  <div className="space-y-5">
                    {project.groups.map((group) => {
                      const isGroupCollapsed = Boolean(collapsedGroups[group.groupKey]);
                      const theme = getGroupTheme(group.groupName);
                      const GroupIcon = theme.icon;

                      return (
                        <div
                          key={group.groupKey}
                          className="space-y-3 bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-2xs transition-all"
                        >
                          {/* Collapsible Group Header */}
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleGroupCollapse(group.groupKey)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                toggleGroupCollapse(group.groupKey);
                              }
                            }}
                            className="flex items-center justify-between gap-2 cursor-pointer select-none group/grp -mx-1 px-1 py-0.5 rounded-lg hover:bg-slate-50 transition-colors"
                          >
                            <div className="flex items-center gap-2.5">
                              <div
                                className={cn(
                                  "size-7 rounded-lg flex items-center justify-center text-white shrink-0 shadow-2xs",
                                  theme.bg
                                )}
                              >
                                <GroupIcon className="size-3.5" />
                              </div>
                              <h4 className="text-sm sm:text-base font-bold text-slate-900 group-hover/grp:text-blue-600 transition-colors">
                                {group.groupName}
                              </h4>
                              <Badge
                                variant="secondary"
                                className={cn(
                                  "px-2 py-0.5 rounded-full text-xs font-semibold",
                                  theme.badgeBg
                                )}
                              >
                                {group.requestTypes.length}
                              </Badge>
                            </div>

                            <div className="size-6 rounded-md bg-slate-50 border border-slate-200/70 flex items-center justify-center text-slate-400 group-hover/grp:text-slate-700 shrink-0">
                              <ChevronDown
                                className={cn(
                                  "size-3.5 transition-transform duration-200",
                                  isGroupCollapsed && "-rotate-90 text-slate-400"
                                )}
                              />
                            </div>
                          </div>

                          {!isGroupCollapsed && (
                            viewMode === "list" ? (
                              <div className="flex flex-col gap-2.5 w-full animate-in fade-in-50 duration-200 pt-1">
                                {group.requestTypes.map((rt) => {
                                  const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                                  const boardName = rt.spaceName || space?.projectName;
                                  return (
                                    <ServiceCard
                                      key={rt.id}
                                      requestType={rt}
                                      boardName={boardName}
                                      isIT={Boolean(isITSection)}
                                      onClick={() => handleSelectType(rt)}
                                      variant="list"
                                    />
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-5 w-full animate-in fade-in-50 duration-200 pt-1">
                                {group.requestTypes.map((rt) => {
                                  const space = spaces.find((s) => String(s.id) === String(rt.serviceDeskId));
                                  const boardName = rt.spaceName || space?.projectName;
                                  return (
                                    <ServiceCard
                                      key={rt.id}
                                      requestType={rt}
                                      boardName={boardName}
                                      isIT={Boolean(isITSection)}
                                      onClick={() => handleSelectType(rt)}
                                      variant="grid"
                                    />
                                  );
                                })}
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                );

                if (!showBoardWrapper) {
                  return (
                    <div key={project.serviceDeskId} className="w-full">
                      {renderProjectGroups()}
                    </div>
                  );
                }

                return (
                  <div
                    key={project.serviceDeskId}
                    className="space-y-4 bg-slate-100/60 rounded-2xl border border-slate-200/80 p-4 sm:p-5 transition-all"
                  >
                    {/* Project Section Header (Collapsible) */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleProjectCollapse(project.serviceDeskId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleProjectCollapse(project.serviceDeskId);
                        }
                      }}
                      className="flex items-center justify-between gap-2 cursor-pointer select-none group/proj -mx-2 px-2 py-1 rounded-xl hover:bg-slate-200/50 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <div className="size-7 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0 group-hover/proj:bg-blue-600 transition-colors">
                          <Layers className="size-3.5 text-blue-400 group-hover/proj:text-white transition-colors" />
                        </div>
                        <h3 className="text-base font-extrabold text-slate-900 tracking-tight group-hover/proj:text-blue-600 transition-colors">
                          {project.projectName}
                        </h3>
                        {project.projectKey && (
                          <Badge
                            variant="outline"
                            className="text-[11px] font-mono font-semibold bg-white text-slate-600 border-slate-200"
                          >
                            {project.projectKey}
                          </Badge>
                        )}
                        <Badge
                          variant="secondary"
                          className="text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 h-auto"
                        >
                          {project.groups.length} {project.groups.length === 1 ? "group" : "groups"} · {totalRequestsInProject} {totalRequestsInProject === 1 ? "service" : "services"}
                        </Badge>
                      </div>

                      <div className="size-7 rounded-lg bg-white border border-slate-200/90 flex items-center justify-center text-slate-500 group-hover/proj:border-slate-300 group-hover/proj:text-slate-700 shrink-0">
                        <ChevronDown
                          className={cn(
                            "size-4 transition-transform duration-200",
                            isProjectCollapsed && "-rotate-90 text-slate-400"
                          )}
                        />
                      </div>
                    </div>

                    {!isProjectCollapsed && renderProjectGroups()}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
