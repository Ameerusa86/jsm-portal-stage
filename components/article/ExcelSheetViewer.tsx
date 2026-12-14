"use client";

import React, { useEffect, useState, useMemo } from "react";
import {
  FileSpreadsheet,
  Download,
  Search,
  X,
  Maximize2,
  Minimize2,
  RotateCw,
  AlertCircle,
  Table2,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { ParsedSheet } from "@/lib/spreadsheet-parser";

export interface ExcelSheetViewerProps {
  pageId: string;
  attId?: string;
  filename?: string;
  downloadUrl?: string;
  defaultSheet?: string;
  maxRows?: number;
  maxCols?: number;
  pageTitle?: string;
  spaceKey?: string;
  serviceDeskId?: string;
}

interface SpreadsheetApiResponse {
  filename: string;
  sheets: ParsedSheet[];
  downloadUrl?: string;
  error?: string;
}

function indexToExcelColLetters(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function isLikelyNumericValue(val: string): boolean {
  if (!val) return false;
  return /^[($+-]?\d[\d,]*(\.\d+)?[%)]?$/.test(val.trim());
}

export const ExcelSheetViewer: React.FC<ExcelSheetViewerProps> = ({
  pageId,
  attId,
  filename,
  downloadUrl: initialDownloadUrl,
  defaultSheet,
  maxRows,
  maxCols,
  pageTitle,
  spaceKey,
  serviceDeskId,
}) => {
  const [data, setData] = useState<SpreadsheetApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [rowFilter, setRowFilter] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const serverDownloadUrl = data?.downloadUrl;
  const fallbackDownloadHref = useMemo(() => {
    if (serverDownloadUrl) return serverDownloadUrl;
    if (!initialDownloadUrl && !pageId) return null;
    const params = new URLSearchParams();
    const rawTarget =
      initialDownloadUrl ||
      (attId
        ? `/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment/${encodeURIComponent(
            attId.startsWith("att") ? attId : `att${attId}`,
          )}/download`
        : filename
          ? `/wiki/download/attachments/${encodeURIComponent(pageId)}/${encodeURIComponent(filename)}`
          : "");
    if (!rawTarget) return null;
    params.set("url", rawTarget);
    if (pageId) params.set("pageId", pageId);
    if (attId) params.set("attId", attId);
    if (filename) params.set("filename", filename);
    params.set("download", "1");
    params.set("fallback", "1");
    return `/api/jsm/knowledgebase/image?${params.toString()}`;
  }, [serverDownloadUrl, initialDownloadUrl, pageId, attId, filename]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const params = new URLSearchParams();
    if (pageId) params.set("pageId", pageId);
    if (attId) params.set("attId", attId);
    if (filename) params.set("filename", filename);
    if (initialDownloadUrl) params.set("url", initialDownloadUrl);
    if (pageTitle) params.set("pageTitle", pageTitle);
    if (spaceKey) params.set("spaceKey", spaceKey);
    if (serviceDeskId) params.set("serviceDeskId", serviceDeskId);

    fetch(`/api/jsm/knowledgebase/spreadsheet?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        const payload = (await res.json()) as SpreadsheetApiResponse;
        if (!res.ok) {
          throw new Error(payload.error || "Unable to load spreadsheet");
        }
        if (!active) return;

        let initialIdx = 0;
        if (defaultSheet && Array.isArray(payload.sheets)) {
          const targetLower = defaultSheet.trim().toLowerCase();
          const foundIdx = payload.sheets.findIndex(
            (s) => s.name.trim().toLowerCase() === targetLower,
          );
          if (foundIdx !== -1) initialIdx = foundIdx;
        }

        setData(payload);
        setActiveSheetIdx(initialIdx);
        setError(null);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to preview this spreadsheet.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    pageId,
    attId,
    filename,
    initialDownloadUrl,
    defaultSheet,
    pageTitle,
    spaceKey,
    serviceDeskId,
    retryCount,
  ]);

  const sheets = data?.sheets || [];
  const currentSheet: ParsedSheet | undefined =
    sheets[activeSheetIdx] || sheets[0];
  const displayFilename = data?.filename || filename || "Excel Spreadsheet";

  const currentHiddenCells = currentSheet?.hiddenCells;
  const hiddenCellsSet = useMemo(() => {
    return new Set(currentHiddenCells || []);
  }, [currentHiddenCells]);

  const isFiltering = rowFilter.trim().length > 0;
  const normalizedFilter = rowFilter.trim().toLowerCase();

  const { visibleRowEntries, totalAvailableRows, hasMacroRowCap } =
    useMemo(() => {
      if (!currentSheet || currentSheet.rows.length === 0) {
        return {
          visibleRowEntries: [] as Array<{
            originalRowIdx: number;
            cells: string[];
          }>,
          totalAvailableRows: 0,
          hasMacroRowCap: false,
        };
      }

      const colCap =
        maxCols && maxCols > 0
          ? Math.min(currentSheet.rows[0].length, maxCols)
          : currentSheet.rows[0].length;

      const allEntries = currentSheet.rows.map((cells, idx) => ({
        originalRowIdx: idx,
        cells: colCap < cells.length ? cells.slice(0, colCap) : cells,
      }));

      if (isFiltering) {
        const filtered = allEntries.filter((entry, idx) => {
          // Always keep row 0 if it looks like a header row and there are other matches
          if (idx === 0) return true;
          return entry.cells.some((c) =>
            c.toLowerCase().includes(normalizedFilter),
          );
        });
        // If only row 0 remained and row 0 itself didn't match the filter, return empty
        if (
          filtered.length === 1 &&
          !filtered[0].cells.some((c) =>
            c.toLowerCase().includes(normalizedFilter),
          )
        ) {
          return {
            visibleRowEntries: [],
            totalAvailableRows: allEntries.length,
            hasMacroRowCap: false,
          };
        }
        return {
          visibleRowEntries: filtered,
          totalAvailableRows: allEntries.length,
          hasMacroRowCap: false,
        };
      }

      const initialCap =
        !showAllRows && maxRows && maxRows > 0
          ? Math.min(allEntries.length, maxRows)
          : allEntries.length;

      return {
        visibleRowEntries: allEntries.slice(0, initialCap),
        totalAvailableRows: allEntries.length,
        hasMacroRowCap: Boolean(
          !showAllRows && maxRows && maxRows > 0 && allEntries.length > maxRows,
        ),
      };
    }, [
      currentSheet,
      isFiltering,
      normalizedFilter,
      showAllRows,
      maxRows,
      maxCols,
    ]);

  const effectiveColCount =
    visibleRowEntries[0]?.cells.length ||
    (currentSheet?.rows[0]?.length
      ? maxCols && maxCols > 0
        ? Math.min(currentSheet.rows[0].length, maxCols)
        : currentSheet.rows[0].length
      : 0);

  if (loading) {
    return (
      <div
        data-kb-excel-viewer="true"
        onClick={(e) => e.stopPropagation()}
        className="my-6 rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs"
      >
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="size-8 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="size-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-slate-800 truncate">
                {displayFilename}
              </p>
              <p className="text-[11px] text-slate-500">
                Loading spreadsheet preview...
              </p>
            </div>
          </div>
          <div className="h-7 w-24 bg-slate-200/70 rounded-lg animate-pulse shrink-0" />
        </div>
        <div className="p-4 space-y-2.5">
          <div className="h-8 w-full bg-slate-100 rounded-lg animate-pulse" />
          <div className="h-7 w-full bg-slate-50 rounded-lg animate-pulse" />
          <div className="h-7 w-full bg-slate-100/70 rounded-lg animate-pulse" />
          <div className="h-7 w-full bg-slate-50 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div
        data-kb-excel-viewer="true"
        onClick={(e) => e.stopPropagation()}
        className="my-6 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-2xs"
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="size-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
            <AlertCircle className="size-5" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-bold text-slate-900 truncate">
              {displayFilename}
            </p>
            <p className="text-xs text-slate-500">
              {error || "Preview unavailable. You can download the Excel file directly."}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setLoading(true);
              setError(null);
              setRetryCount((c) => c + 1);
            }}
            className="h-8 px-3 text-xs font-semibold rounded-xl cursor-pointer gap-1.5"
          >
            <RotateCw className="size-3.5" />
            <span>Retry</span>
          </Button>

          {fallbackDownloadHref && (
            <Button
              variant="default"
              size="sm"
              render={
                <a
                  href={fallbackDownloadHref}
                  download={displayFilename}
                />
              }
              className="h-8 px-3.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-xl cursor-pointer gap-1.5"
            >
              <Download className="size-3.5" />
              <span>Download</span>
            </Button>
          )}
        </div>
      </div>
    );
  }

  const renderSpreadsheetSurface = (inModal: boolean) => (
    <div
      data-kb-excel-viewer="true"
      onClick={(e) => e.stopPropagation()}
      className={
        inModal
          ? "flex flex-col h-full w-full bg-white overflow-hidden"
          : "my-6 rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-xs"
      }
    >
      {/* Top Spreadsheet Toolbar */}
      <div className="px-3.5 sm:px-4 py-2.5 bg-slate-50/90 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="size-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shadow-2xs shrink-0">
            <FileSpreadsheet className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs sm:text-sm font-bold text-slate-900 truncate max-w-[200px] sm:max-w-[340px]">
                {displayFilename}
              </span>
              {currentSheet && currentSheet.totalRows > 0 && (
                <Badge
                  variant="secondary"
                  className="hidden sm:inline-flex text-[10px] font-semibold px-2 py-0 bg-emerald-50 text-emerald-700 border border-emerald-200/80 shrink-0"
                >
                  {currentSheet.totalRows}{" "}
                  {currentSheet.totalRows === 1 ? "row" : "rows"} ·{" "}
                  {currentSheet.totalCols}{" "}
                  {currentSheet.totalCols === 1 ? "col" : "cols"}
                </Badge>
              )}
            </div>
          </div>
        </div>

        {/* Filter + Fullscreen + Download Controls */}
        <div className="flex items-center gap-2 ml-auto">
          {currentSheet && currentSheet.rows.length > 2 && (
            <div className="relative">
              <Search className="size-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={rowFilter}
                onChange={(e) => setRowFilter(e.target.value)}
                placeholder="Filter rows..."
                aria-label="Filter spreadsheet rows"
                className="h-8 w-32 sm:w-44 pl-8 pr-7 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition-all"
              />
              {rowFilter && (
                <button
                  type="button"
                  onClick={() => setRowFilter("")}
                  aria-label="Clear row filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsFullscreen(!inModal)}
            className="h-8 px-2.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border-slate-200 rounded-xl cursor-pointer gap-1.5"
            title={inModal ? "Exit fullscreen" : "Expand spreadsheet"}
          >
            {inModal ? (
              <>
                <Minimize2 className="size-3.5 text-slate-500" />
                <span className="hidden sm:inline">Close</span>
              </>
            ) : (
              <>
                <Maximize2 className="size-3.5 text-slate-500" />
                <span className="hidden md:inline">Expand</span>
              </>
            )}
          </Button>

          {fallbackDownloadHref && (
            <Button
              variant="outline"
              size="sm"
              render={
                <a
                  href={fallbackDownloadHref}
                  download={displayFilename}
                />
              }
              className="h-8 px-2.5 sm:px-3 text-xs font-semibold text-emerald-700 bg-emerald-50/80 hover:bg-emerald-100/80 border-emerald-200 rounded-xl cursor-pointer gap-1.5"
              title={`Download ${displayFilename}`}
            >
              <Download className="size-3.5 text-emerald-600" />
              <span className="hidden sm:inline">Download</span>
            </Button>
          )}
        </div>
      </div>

      {/* Worksheet Tabs Bar (when multiple tabs exist) */}
      {sheets.length > 1 && (
        <div
          role="tablist"
          aria-label="Spreadsheet worksheets"
          className="px-3 py-1.5 bg-slate-100/80 border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
        >
          {sheets.map((sheet, idx) => {
            const isActive = idx === activeSheetIdx;
            return (
              <button
                key={`${sheet.name}-${idx}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setActiveSheetIdx(idx);
                  setRowFilter("");
                  setShowAllRows(false);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                  isActive
                    ? "bg-white text-emerald-700 shadow-2xs border border-slate-200/90"
                    : "text-slate-600 hover:text-slate-900 hover:bg-white/60 border border-transparent"
                }`}
              >
                <Table2
                  className={`size-3.5 ${
                    isActive ? "text-emerald-600" : "text-slate-400"
                  }`}
                />
                <span>{sheet.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main Scrollable Grid Area */}
      {!currentSheet || currentSheet.rows.length === 0 ? (
        <div className="p-10 text-center text-xs sm:text-sm text-slate-500">
          This worksheet has no populated cells.
        </div>
      ) : visibleRowEntries.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-700">
            No rows matching &ldquo;{rowFilter}&rdquo;
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setRowFilter("")}
            className="cursor-pointer"
          >
            Clear Filter
          </Button>
        </div>
      ) : (
        <div
          className={`w-full overflow-auto ${
            inModal ? "flex-1" : "max-h-[480px]"
          }`}
        >
          <table className="kb-excel-grid-table w-full border-collapse text-xs sm:text-[13px] leading-snug text-slate-800">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-100 text-slate-500 border-b border-slate-200">
                <th className="w-10 min-w-10 px-2 py-1.5 text-center font-mono text-[10px] font-semibold bg-slate-100 border-r border-slate-200 select-none">
                  #
                </th>
                {Array.from({ length: effectiveColCount }).map((_, cIdx) => {
                  const colW = currentSheet.colWidths?.[cIdx];
                  return (
                    <th
                      key={cIdx}
                      style={
                        colW && colW > 0
                          ? { minWidth: `${colW}px` }
                          : { minWidth: "96px" }
                      }
                      className="px-2.5 py-1.5 text-center font-mono text-[10px] font-semibold text-slate-500 bg-slate-100 border-r border-slate-200 last:border-r-0 select-none"
                    >
                      {indexToExcelColLetters(cIdx)}
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {visibleRowEntries.map((entry) => {
                const rIdx = entry.originalRowIdx;
                const isFirstRow = rIdx === 0;

                return (
                  <tr
                    key={rIdx}
                    className={
                      isFirstRow
                        ? "bg-slate-50/95 font-semibold text-slate-900 border-b border-slate-200"
                        : "border-b border-slate-100 hover:bg-emerald-50/35 even:bg-slate-50/30 transition-colors"
                    }
                  >
                    {/* Excel Row Number Gutter */}
                    <td className="w-10 min-w-10 px-2 py-2 text-center font-mono text-[10px] font-medium text-slate-400 bg-slate-50 border-r border-slate-200 select-none align-top">
                      {rIdx + 1}
                    </td>

                    {entry.cells.map((cellValue, cIdx) => {
                      const coordKey = `${rIdx}:${cIdx}`;
                      if (!isFiltering && hiddenCellsSet.has(coordKey)) {
                        return null;
                      }

                      const span = !isFiltering
                        ? currentSheet.merges?.[coordKey]
                        : undefined;
                      const isNumeric =
                        !isFirstRow && isLikelyNumericValue(cellValue);

                      return (
                        <td
                          key={cIdx}
                          rowSpan={span?.rowSpan}
                          colSpan={span?.colSpan}
                          className={`px-3 py-2 border-r border-slate-200/80 last:border-r-0 align-top whitespace-pre-line ${
                            isNumeric ? "text-right font-mono tabular-nums" : "text-left"
                          } ${isFirstRow ? "font-bold text-slate-900 bg-slate-50/95" : "text-slate-700"}`}
                        >
                          {cellValue}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer Status / Show All Rows Toggle */}
      {(hasMacroRowCap ||
        currentSheet?.truncatedRows ||
        (sheets.length === 1 && currentSheet?.name)) && (
        <div className="px-4 py-2 bg-slate-50 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-600">
              Sheet: {currentSheet?.name}
            </span>
            {currentSheet?.truncatedRows && (
              <span>
                · Showing first {currentSheet.rows.length} of{" "}
                {currentSheet.totalRows} rows (download for full workbook)
              </span>
            )}
          </div>

          {hasMacroRowCap && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setShowAllRows(true)}
              className="text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 font-semibold cursor-pointer gap-1"
            >
              <span>Show all {totalAvailableRows} rows</span>
              <ChevronDown className="size-3.5" />
            </Button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <>
      {renderSpreadsheetSurface(false)}

      {isFullscreen && (
        <Dialog open={isFullscreen} onOpenChange={setIsFullscreen}>
          <DialogContent
            showCloseButton={false}
            className="sm:max-w-[94vw]! w-[94vw]! h-[88vh]! p-0! gap-0! overflow-hidden rounded-2xl border border-slate-200 shadow-2xl bg-white"
          >
            <DialogTitle className="sr-only">
              {displayFilename} — Fullscreen Spreadsheet Preview
            </DialogTitle>
            <DialogDescription className="sr-only">
              Interactive spreadsheet preview for {displayFilename}.
            </DialogDescription>
            {renderSpreadsheetSurface(true)}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
};
