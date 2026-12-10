"use client";

import React, { RefObject } from "react";
import { Search, X, ArrowLeft } from "lucide-react";
import { QuickSearchDropdown } from "@/components/QuickSearchDropdown";
import {
  JsmSpace,
  KnowledgeBaseArticle,
  RequestTypeWithGroup,
} from "@/types/jsm";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface HeroSearchProps {
  spaceParamId: string | null;
  spaceCategoryParam?: string | null;
  spaces: JsmSpace[];
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  isSearchOpen: boolean;
  setIsSearchOpen: (isOpen: boolean) => void;
  selectedSearchIndex: number;
  setSelectedSearchIndex: React.Dispatch<React.SetStateAction<number>>;
  searchDropdownResults: RequestTypeWithGroup[];
  kbResults: KnowledgeBaseArticle[];
  kbLoading: boolean;
  handleSelectType: (rt: RequestTypeWithGroup & { portalUrl?: string }) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  compact?: boolean;
  onBackToSpaces?: () => void;
}

export const HeroSearch: React.FC<HeroSearchProps> = ({
  spaceParamId,
  spaceCategoryParam,
  spaces,
  searchQuery,
  setSearchQuery,
  isSearchOpen,
  setIsSearchOpen,
  selectedSearchIndex,
  setSelectedSearchIndex,
  searchDropdownResults,
  kbResults,
  kbLoading,
  handleSelectType,
  searchInputRef,
  compact = false,
  onBackToSpaces,
}) => {
  const currentSpace =
    spaceParamId && spaceParamId !== "all"
      ? spaces.find((s) => String(s.id) === String(spaceParamId))
      : null;

  const isITCategory =
    spaceCategoryParam && (spaceParamId === "all" || !spaceParamId);

  const displayTitle = currentSpace
    ? currentSpace.projectName
    : isITCategory
      ? spaceCategoryParam === "Information Technology"
        ? "Technology Solutions"
        : spaceCategoryParam
      : "Welcome to EMS|MC Help Center";

  const displaySubtitle = currentSpace
    ? `Search across all articles and request types, or browse services in ${currentSpace.projectName}.`
    : isITCategory
      ? "Search across all articles and request types, or browse IT solutions below."
      : "Search for solutions or select a category below to get started.";

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isSearchOpen || searchDropdownResults.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedSearchIndex((prev) =>
        prev < searchDropdownResults.length - 1 ? prev + 1 : 0,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedSearchIndex((prev) =>
        prev > 0 ? prev - 1 : searchDropdownResults.length - 1,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (searchDropdownResults[selectedSearchIndex]) {
        handleSelectType(searchDropdownResults[selectedSearchIndex]);
      }
    } else if (e.key === "Escape") {
      setIsSearchOpen(false);
    }
  };

  return (
    <section
      className={`relative z-20 w-full bg-linear-to-b from-slate-900 via-slate-900 to-slate-800 text-white px-4 sm:px-6 lg:px-8 xl:px-10 2xl:px-12 overflow-visible border-b border-slate-800 ${
        compact ? "py-5 sm:py-6" : "py-8 sm:py-11"
      }`}
    >
      {/* Subtle Background Elements */}
      <div className="absolute inset-0 opacity-10 pointer-events-none bg-[radial-gradient(#3b82f6_1px,transparent_1px)] bg-size-[24px_24px]" />

      {compact ? (
        /* COMPACT FULL-WIDTH SUB-HEADER FOR CATALOG & FORM VIEWS */
        <div className="relative w-full flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 lg:gap-8">
          <div className="min-w-0 flex-1 space-y-1">
            {onBackToSpaces && (currentSpace || isITCategory) && (
              <div className="flex items-center gap-2 text-xs font-medium text-slate-400 mb-1">
                <button
                  type="button"
                  onClick={onBackToSpaces}
                  className="hover:text-blue-400 transition-colors cursor-pointer inline-flex items-center gap-1 font-semibold text-slate-300"
                >
                  <ArrowLeft className="size-3.5" />
                  <span>Help Center</span>
                </button>
                <span className="text-slate-600">/</span>
                <span className="text-slate-200 truncate">{displayTitle}</span>
                {currentSpace?.category && (
                  <Badge
                    variant="outline"
                    className="text-[10px] font-semibold bg-blue-500/15 text-blue-300 border-blue-400/30 rounded-full px-2 py-0 h-4"
                  >
                    {currentSpace.category}
                  </Badge>
                )}
              </div>
            )}
            <h1 className="text-xl sm:text-2xl md:text-3xl font-extrabold tracking-tight text-white leading-tight">
              {displayTitle}
            </h1>
            <p className="text-slate-300 text-xs sm:text-sm font-normal leading-relaxed max-w-2xl">
              {displaySubtitle}
            </p>
          </div>

          {/* Right-aligned Omni Search Bar on Desktop */}
          <div className="w-full lg:w-[460px] xl:w-[560px] 2xl:w-[640px] shrink-0 relative z-30">
            <div className="relative w-full shadow-xl rounded-xl">
              <div className="absolute inset-y-0 left-0 pl-3.5 sm:pl-4 flex items-center pointer-events-none">
                <Search className="h-4 w-4 sm:h-5 sm:w-5 text-slate-400" />
              </div>
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => {
                  if (searchQuery.trim()) setIsSearchOpen(true);
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setIsSearchOpen(true);
                  setSelectedSearchIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search for help, articles, or request types..."
                className="block w-full bg-white pl-10 sm:pl-12 pr-10 py-3 rounded-xl border-0 text-slate-900 placeholder:text-slate-400 focus:ring-4 focus:ring-blue-500/30 text-sm sm:text-base outline-none shadow-lg transition-all"
              />
              {searchQuery && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    setSearchQuery("");
                    setIsSearchOpen(false);
                  }}
                  className="absolute inset-y-0 right-2 my-auto text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                  aria-label="Clear search query"
                >
                  <X className="size-4" />
                </Button>
              )}
            </div>

            <QuickSearchDropdown
              isOpen={isSearchOpen}
              query={searchQuery}
              results={searchDropdownResults}
              spaces={spaces}
              kbResults={kbResults}
              kbLoading={kbLoading}
              selectedIndex={selectedSearchIndex}
              onSelect={handleSelectType}
              onClose={() => setIsSearchOpen(false)}
            />
          </div>
        </div>
      ) : (
        /* HOME VIEW HERO */
        <div className="relative w-full text-center space-y-2.5 sm:space-y-3">
          <h1 className="text-2xl sm:text-4xl md:text-5xl font-extrabold tracking-tight text-white leading-tight">
            {displayTitle}
          </h1>

          <p className="text-slate-300 text-sm sm:text-base max-w-2xl mx-auto font-normal leading-relaxed">
            {displaySubtitle}
          </p>

          <div className="max-w-3xl xl:max-w-4xl mx-auto relative z-30 mt-5 sm:mt-6">
            <div className="relative w-full shadow-2xl rounded-2xl">
              <div className="absolute inset-y-0 left-0 pl-4 sm:pl-5 flex items-center pointer-events-none">
                <Search className="h-5 w-5 text-slate-400" />
              </div>
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => {
                  if (searchQuery.trim()) setIsSearchOpen(true);
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setIsSearchOpen(true);
                  setSelectedSearchIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search for help, articles, or request types..."
                className="block w-full bg-white pl-11 sm:pl-14 pr-11 py-3.5 sm:py-4 rounded-2xl border-0 text-slate-900 placeholder:text-slate-400 focus:ring-4 focus:ring-blue-500/30 text-sm sm:text-base md:text-lg outline-none shadow-xl transition-all"
              />
              {searchQuery && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => {
                    setSearchQuery("");
                    setIsSearchOpen(false);
                  }}
                  className="absolute inset-y-0 right-2 my-auto text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                  aria-label="Clear search query"
                >
                  <X className="size-5" />
                </Button>
              )}
            </div>

            <QuickSearchDropdown
              isOpen={isSearchOpen}
              query={searchQuery}
              results={searchDropdownResults}
              spaces={spaces}
              kbResults={kbResults}
              kbLoading={kbLoading}
              selectedIndex={selectedSearchIndex}
              onSelect={handleSelectType}
              onClose={() => setIsSearchOpen(false)}
            />
          </div>
        </div>
      )}
    </section>
  );
};
