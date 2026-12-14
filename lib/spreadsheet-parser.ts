import { inflateRawSync } from "node:zlib";

export interface MergedCellSpan {
  rowSpan: number;
  colSpan: number;
}

export interface ParsedSheet {
  name: string;
  rows: string[][];
  merges?: Record<string, MergedCellSpan>;
  hiddenCells?: string[];
  colWidths?: number[];
  totalRows: number;
  totalCols: number;
  truncatedRows?: boolean;
  truncatedCols?: boolean;
}

export interface ParsedWorkbook {
  filename: string;
  sheets: ParsedSheet[];
}

const MAX_UNZIPPED_ENTRY_BYTES = 32 * 1024 * 1024; // 32 MB per XML entry guard
const MAX_PREVIEW_ROWS = 1500;
const MAX_PREVIEW_COLS = 80;

/* =========================================================================
   1. Minimal PKZIP Central Directory Reader (for .xlsx / .xlsm)
   ========================================================================= */

function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  const len = buffer.length;
  if (len < 22) return entries;

  // Locate End of Central Directory (EOCD) signature 0x06054b50 scanning backwards
  const minSearch = Math.max(0, len - 65557);
  let eocdOffset = -1;
  for (let i = len - 22; i >= minSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) return entries;

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > len) return entries;

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= len; i++) {
    const sig = buffer.readUInt32LE(ptr);
    if (sig !== 0x02014b50) break;

    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const uncompressedSize = buffer.readUInt32LE(ptr + 24);
    const fileNameLen = buffer.readUInt16LE(ptr + 28);
    const extraFieldLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const nameEnd = ptr + 46 + fileNameLen;
    if (nameEnd > len) break;

    const rawName = buffer
      .subarray(ptr + 46, nameEnd)
      .toString("utf8")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");

    ptr = nameEnd + extraFieldLen + commentLen;

    // Only extract XML / rels files needed for spreadsheet parsing
    if (
      rawName.endsWith("/") ||
      !/(?:\.xml|\.rels)$/i.test(rawName) ||
      uncompressedSize > MAX_UNZIPPED_ENTRY_BYTES
    ) {
      continue;
    }

    if (localHeaderOffset + 30 > len) continue;
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataStart > len || dataEnd > len) continue;

    const slice = buffer.subarray(dataStart, dataEnd);
    try {
      if (compressionMethod === 0) {
        entries.set(rawName, slice);
      } else if (compressionMethod === 8) {
        const inflated = inflateRawSync(slice, {
          maxOutputLength: MAX_UNZIPPED_ENTRY_BYTES,
        });
        entries.set(rawName, inflated);
      }
    } catch {
      // Skip unreadable entry
    }
  }

  return entries;
}

/* =========================================================================
   2. XML & OOXML Utilities
   ========================================================================= */

function decodeXmlText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return code === 0x000d ? "" : String.fromCharCode(code);
    });
}

function getXmlAttr(tagAttrs: string, attrName: string): string | undefined {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i",
  );
  const match = tagAttrs.match(regex);
  if (!match) return undefined;
  return decodeXmlText(match[1] ?? match[2] ?? "");
}

function colLettersToIndex(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
    } else if (code >= 97 && code <= 122) {
      col = col * 26 + (code - 96);
    }
  }
  return col - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = ref.match(/^([A-Za-z]+)(\d+)$/);
  if (!m) return null;
  return {
    col: colLettersToIndex(m[1]),
    row: parseInt(m[2], 10) - 1,
  };
}

/* =========================================================================
   3. Excel Number / Date Formatting
   ========================================================================= */

const BUILTIN_DATE_NUMFMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57,
]);

const BUILTIN_PERCENT_NUMFMTS = new Set([9, 10]);

function isDateFormatCode(numFmtId: number, formatCode?: string): boolean {
  if (BUILTIN_DATE_NUMFMTS.has(numFmtId)) return true;
  if (!formatCode) return false;
  // Strip quoted literals, color tags [Red], locale tags [$-409], and escaped chars
  const cleaned = formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "")
    .split(";")[0];
  // Must contain date/time tokens and not numeric placeholders (#, 0, ?)
  if (/[#0?]/.test(cleaned)) return false;
  return /[ymdhs]/i.test(cleaned);
}

function isPercentFormatCode(numFmtId: number, formatCode?: string): boolean {
  if (BUILTIN_PERCENT_NUMFMTS.has(numFmtId)) return true;
  if (!formatCode) return false;
  const cleaned = formatCode.replace(/"[^"]*"/g, "").split(";")[0];
  return cleaned.includes("%");
}

function formatExcelSerialDate(
  serial: number,
  date1904: boolean,
  formatCode?: string,
): string {
  if (!Number.isFinite(serial)) return String(serial);

  let days = Math.floor(serial);
  const frac = serial - days;

  let baseUtcMs: number;
  if (date1904) {
    // 1904-01-01 is serial 0
    baseUtcMs = Date.UTC(1904, 0, 1);
  } else {
    // Excel 1900 date system (accounting for Excel's fictional 1900-02-29 at serial 60)
    if (days >= 60) days -= 1;
    baseUtcMs = Date.UTC(1899, 11, 31);
  }

  const totalSeconds = Math.round(frac * 86400);
  const dt = new Date(baseUtcMs + days * 86400000 + totalSeconds * 1000);
  if (isNaN(dt.getTime())) return String(serial);

  const isTimeOnly =
    serial >= 0 &&
    serial < 1 &&
    (!formatCode || (!/[ymd]/i.test(formatCode) && /[hs]/i.test(formatCode)));

  if (isTimeOnly) {
    const hh = String(dt.getUTCHours()).padStart(2, "0");
    const mm = String(dt.getUTCMinutes()).padStart(2, "0");
    const ss = dt.getUTCSeconds();
    return ss > 0 ? `${hh}:${mm}:${String(ss).padStart(2, "0")}` : `${hh}:${mm}`;
  }

  const dateStr = dt.toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });

  if (totalSeconds > 0 && formatCode && /h/i.test(formatCode)) {
    const hh = String(dt.getUTCHours()).padStart(2, "0");
    const mm = String(dt.getUTCMinutes()).padStart(2, "0");
    return `${dateStr} ${hh}:${mm}`;
  }

  return dateStr;
}

function formatExcelNumber(
  num: number,
  numFmtId: number,
  formatCode: string | undefined,
  date1904: boolean,
): string {
  if (!Number.isFinite(num)) return String(num);

  if (isDateFormatCode(numFmtId, formatCode) && num > -1 && num < 2958465) {
    return formatExcelSerialDate(num, date1904, formatCode);
  }

  if (isPercentFormatCode(numFmtId, formatCode)) {
    const decimalsMatch = formatCode?.split(";")[0]?.match(/0\.(0+)/);
    const decimals =
      decimalsMatch?.[1]?.length ?? (numFmtId === 10 ? 2 : numFmtId === 9 ? 0 : 1);
    return `${(num * 100).toFixed(Math.min(4, decimals))}%`;
  }

  // Currency detection ($ or [$$...])
  const firstSection = formatCode?.split(";")[0] || "";
  const hasDollar =
    firstSection.includes("$") ||
    [5, 6, 7, 8, 42, 44].includes(numFmtId);

  if (hasDollar) {
    const hasDecimals =
      firstSection.includes(".0") || [7, 8, 44].includes(numFmtId);
    return num.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: hasDecimals ? 2 : 2,
    });
  }

  const hasThousands =
    firstSection.includes("#,##") || [3, 4, 37, 38, 39, 40].includes(numFmtId);
  if (hasThousands) {
    const decimalsMatch = firstSection.match(/0\.(0+)/);
    const decimals = decimalsMatch?.[1]?.length ?? ([4, 39, 40].includes(numFmtId) ? 2 : 0);
    return num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: Math.max(decimals, 2),
    });
  }

  // Clean floating point representation noise (e.g. 0.30000000000000004 -> 0.3)
  if (!Number.isInteger(num)) {
    return String(Number(num.toPrecision(12)));
  }
  return String(num);
}

/* =========================================================================
   4. OOXML (.xlsx / .xlsm) Workbook Parser
   ========================================================================= */

interface XlsxStyleInfo {
  cellXfNumFmtIds: number[];
  customNumFmts: Map<number, string>;
}

function parseXlsxStyles(xml?: string): XlsxStyleInfo {
  const customNumFmts = new Map<number, string>();
  const cellXfNumFmtIds: number[] = [];
  if (!xml) return { cellXfNumFmtIds, customNumFmts };

  const numFmtsBlock = xml.match(/<numFmts\b[^>]*>([\s\S]*?)<\/numFmts>/i)?.[1];
  if (numFmtsBlock) {
    const fmtRegex = /<numFmt\b([^>]*)\/?\s*>/gi;
    let m: RegExpExecArray | null;
    while ((m = fmtRegex.exec(numFmtsBlock)) !== null) {
      const idStr = getXmlAttr(m[1], "numFmtId");
      const code = getXmlAttr(m[1], "formatCode");
      if (idStr !== undefined && code !== undefined) {
        customNumFmts.set(parseInt(idStr, 10), code);
      }
    }
  }

  const cellXfsBlock = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i)?.[1];
  if (cellXfsBlock) {
    const xfRegex = /<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/gi;
    let m: RegExpExecArray | null;
    while ((m = xfRegex.exec(cellXfsBlock)) !== null) {
      const idStr = getXmlAttr(m[1], "numFmtId");
      cellXfNumFmtIds.push(idStr ? parseInt(idStr, 10) : 0);
    }
  }

  return { cellXfNumFmtIds, customNumFmts };
}

function extractRichTextFromXmlFragment(fragment: string): string {
  // Remove phonetic pronunciation guide runs <rPh>...</rPh> so they don't duplicate text
  const withoutPhonetic = fragment.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, "");
  const parts: string[] = [];
  const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/gi;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(withoutPhonetic)) !== null) {
    parts.push(decodeXmlText(m[1]));
  }
  return parts.join("");
}

function parseSharedStrings(xml?: string): string[] {
  const strings: string[] = [];
  if (!xml) return strings;

  const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/gi;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    strings.push(extractRichTextFromXmlFragment(m[1]));
  }
  return strings;
}

function normalizeSheetGrid(params: {
  name: string;
  cellMap: Map<string, string>;
  maxRowIdx: number;
  maxColIdx: number;
  mergesRaw: Array<{ r1: number; c1: number; r2: number; c2: number }>;
  colWidthMap: Map<number, number>;
}): ParsedSheet {
  const { name, cellMap, maxRowIdx, maxColIdx, mergesRaw, colWidthMap } = params;

  if (maxRowIdx < 0 || maxColIdx < 0) {
    return {
      name,
      rows: [],
      totalRows: 0,
      totalCols: 0,
    };
  }

  const totalRows = maxRowIdx + 1;
  const totalCols = maxColIdx + 1;
  const truncatedRows = totalRows > MAX_PREVIEW_ROWS;
  const truncatedCols = totalCols > MAX_PREVIEW_COLS;

  const cappedRows = Math.min(totalRows, MAX_PREVIEW_ROWS);
  const cappedCols = Math.min(totalCols, MAX_PREVIEW_COLS);

  const rows: string[][] = [];
  let lastNonEmptyRow = -1;
  let lastNonEmptyCol = -1;

  for (let r = 0; r < cappedRows; r++) {
    const rowArr: string[] = new Array(cappedCols).fill("");
    for (let c = 0; c < cappedCols; c++) {
      const val = cellMap.get(`${r}:${c}`) ?? "";
      if (val !== "") {
        rowArr[c] = val;
        if (r > lastNonEmptyRow) lastNonEmptyRow = r;
        if (c > lastNonEmptyCol) lastNonEmptyCol = c;
      }
    }
    rows.push(rowArr);
  }

  // Account for merged regions extending beyond the last text cell
  const merges: Record<string, MergedCellSpan> = {};
  const hiddenCellsSet = new Set<string>();

  for (const m of mergesRaw) {
    if (m.r1 >= cappedRows || m.c1 >= cappedCols) continue;
    const r2 = Math.min(m.r2, cappedRows - 1);
    const c2 = Math.min(m.c2, cappedCols - 1);
    const rowSpan = r2 - m.r1 + 1;
    const colSpan = c2 - m.c1 + 1;
    if (rowSpan <= 1 && colSpan <= 1) continue;

    // Only keep merges if the anchor cell has content or lies within populated bounds
    if (
      (cellMap.get(`${m.r1}:${m.c1}`) ?? "") !== "" ||
      (m.r1 <= lastNonEmptyRow && m.c1 <= lastNonEmptyCol)
    ) {
      if (r2 > lastNonEmptyRow) lastNonEmptyRow = r2;
      if (c2 > lastNonEmptyCol) lastNonEmptyCol = c2;
      merges[`${m.r1}:${m.c1}`] = { rowSpan, colSpan };
      for (let rr = m.r1; rr <= r2; rr++) {
        for (let cc = m.c1; cc <= c2; cc++) {
          if (rr !== m.r1 || cc !== m.c1) {
            hiddenCellsSet.add(`${rr}:${cc}`);
          }
        }
      }
    }
  }

  if (lastNonEmptyRow === -1 || lastNonEmptyCol === -1) {
    return {
      name,
      rows: [],
      totalRows: 0,
      totalCols: 0,
    };
  }

  const trimmedRowCount = lastNonEmptyRow + 1;
  const trimmedColCount = lastNonEmptyCol + 1;
  const trimmedRows = rows
    .slice(0, trimmedRowCount)
    .map((r) => r.slice(0, trimmedColCount));

  const colWidths: number[] = [];
  for (let c = 0; c < trimmedColCount; c++) {
    const excelCharWidth = colWidthMap.get(c);
    if (excelCharWidth && excelCharWidth > 0) {
      colWidths.push(
        Math.max(64, Math.min(420, Math.round(excelCharWidth * 8 + 16))),
      );
    } else {
      colWidths.push(0);
    }
  }

  return {
    name,
    rows: trimmedRows,
    merges: Object.keys(merges).length > 0 ? merges : undefined,
    hiddenCells:
      hiddenCellsSet.size > 0 ? Array.from(hiddenCellsSet) : undefined,
    colWidths: colWidths.some((w) => w > 0) ? colWidths : undefined,
    totalRows: truncatedRows ? totalRows : trimmedRowCount,
    totalCols: truncatedCols ? totalCols : trimmedColCount,
    truncatedRows,
    truncatedCols,
  };
}

function parseXlsxWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: XlsxStyleInfo,
  date1904: boolean,
): ParsedSheet {
  const cellMap = new Map<string, string>();
  let maxRowIdx = -1;
  let maxColIdx = -1;

  // 1. Column widths
  const colWidthMap = new Map<number, number>();
  const colsBlock = xml.match(/<(?:\w+:)?cols\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cols>/i)?.[1];
  if (colsBlock) {
    const colRegex = /<(?:\w+:)?col\b([^>]*)\/?\s*>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = colRegex.exec(colsBlock)) !== null) {
      const min = parseInt(getXmlAttr(cm[1], "min") || "0", 10);
      const max = parseInt(getXmlAttr(cm[1], "max") || "0", 10);
      const width = parseFloat(getXmlAttr(cm[1], "width") || "0");
      const hidden = getXmlAttr(cm[1], "hidden");
      if (min > 0 && max >= min && max - min < 200) {
        for (let c = min - 1; c <= max - 1; c++) {
          if (hidden !== "1" && hidden !== "true" && width > 0) {
            colWidthMap.set(c, width);
          }
        }
      }
    }
  }

  // 2. Worksheet rows & cells
  const sheetData =
    xml.match(/<(?:\w+:)?sheetData\b[^>]*>([\s\S]*?)<\/(?:\w+:)?sheetData>/i)?.[1] ||
    xml;

  const rowRegex = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/gi;
  let rm: RegExpExecArray | null;
  let fallbackRowIdx = 0;

  while ((rm = rowRegex.exec(sheetData)) !== null) {
    const rowAttrs = rm[1];
    const hiddenAttr = getXmlAttr(rowAttrs, "hidden");
    const rAttr = getXmlAttr(rowAttrs, "r");
    const rowIdx = rAttr ? parseInt(rAttr, 10) - 1 : fallbackRowIdx;
    fallbackRowIdx = rowIdx + 1;

    if (hiddenAttr === "1" || hiddenAttr === "true") continue;
    if (rowIdx > maxRowIdx) maxRowIdx = rowIdx;
    if (rowIdx >= MAX_PREVIEW_ROWS) continue;

    const rowInner = rm[2];
    const cellRegex =
      /<(?:\w+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/gi;
    let cellMatch: RegExpExecArray | null;
    let fallbackColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowInner)) !== null) {
      const cAttrs = cellMatch[1];
      const cInner = cellMatch[2] || "";
      if (!cInner) {
        fallbackColIdx++;
        continue;
      }

      const ref = getXmlAttr(cAttrs, "r");
      const coord = ref ? parseCellRef(ref) : null;
      const cIdx = coord ? coord.col : fallbackColIdx;
      fallbackColIdx = cIdx + 1;

      if (cIdx > maxColIdx) maxColIdx = cIdx;
      if (cIdx >= MAX_PREVIEW_COLS) continue;

      const cellType = getXmlAttr(cAttrs, "t") || "n";
      const styleIdxStr = getXmlAttr(cAttrs, "s");
      const styleIdx = styleIdxStr ? parseInt(styleIdxStr, 10) : -1;

      let displayValue = "";

      if (cellType === "inlineStr") {
        const isMatch = cInner.match(
          /<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/i,
        );
        displayValue = extractRichTextFromXmlFragment(isMatch ? isMatch[1] : cInner);
      } else {
        const vMatch = cInner.match(
          /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/i,
        );
        const rawV = vMatch ? decodeXmlText(vMatch[1]) : "";

        if (cellType === "s") {
          const sstIdx = parseInt(rawV, 10);
          displayValue =
            Number.isFinite(sstIdx) && sharedStrings[sstIdx] !== undefined
              ? sharedStrings[sstIdx]
              : rawV;
        } else if (cellType === "str" || cellType === "e") {
          displayValue = rawV;
        } else if (cellType === "b") {
          displayValue = rawV === "1" || rawV.toLowerCase() === "true" ? "TRUE" : "FALSE";
        } else if (cellType === "d") {
          const dt = new Date(rawV);
          displayValue = isNaN(dt.getTime())
            ? rawV
            : dt.toLocaleDateString("en-US", {
                year: "numeric",
                month: "short",
                day: "numeric",
              });
        } else if (rawV !== "") {
          const num = Number(rawV);
          if (Number.isFinite(num)) {
            const numFmtId =
              styleIdx >= 0 && styleIdx < styles.cellXfNumFmtIds.length
                ? styles.cellXfNumFmtIds[styleIdx]
                : 0;
            const fmtCode = styles.customNumFmts.get(numFmtId);
            displayValue = formatExcelNumber(num, numFmtId, fmtCode, date1904);
          } else {
            displayValue = rawV;
          }
        }
      }

      if (displayValue !== "") {
        cellMap.set(`${rowIdx}:${cIdx}`, displayValue.trim());
      }
    }
  }

  // 3. Merged cell ranges
  const mergesRaw: Array<{ r1: number; c1: number; r2: number; c2: number }> =
    [];
  const mergesBlock = xml.match(
    /<(?:\w+:)?mergeCells\b[^>]*>([\s\S]*?)<\/(?:\w+:)?mergeCells>/i,
  )?.[1];
  if (mergesBlock) {
    const mergeRegex = /<(?:\w+:)?mergeCell\b([^>]*)\/?\s*>/gi;
    let mm: RegExpExecArray | null;
    while ((mm = mergeRegex.exec(mergesBlock)) !== null) {
      const refRange = getXmlAttr(mm[1], "ref");
      if (!refRange) continue;
      const [startRef, endRef] = refRange.split(":");
      if (!startRef || !endRef) continue;
      const p1 = parseCellRef(startRef);
      const p2 = parseCellRef(endRef);
      if (p1 && p2) {
        mergesRaw.push({
          r1: Math.min(p1.row, p2.row),
          c1: Math.min(p1.col, p2.col),
          r2: Math.max(p1.row, p2.row),
          c2: Math.max(p1.col, p2.col),
        });
      }
    }
  }

  return normalizeSheetGrid({
    name,
    cellMap,
    maxRowIdx,
    maxColIdx,
    mergesRaw,
    colWidthMap,
  });
}

function parseXlsxBuffer(buffer: Buffer, filename: string): ParsedWorkbook {
  const entries = extractZipEntries(buffer);

  const getEntryXml = (targetPath: string): string | undefined => {
    const clean = targetPath.replace(/^\/+/, "");
    const direct = entries.get(clean);
    if (direct) return direct.toString("utf8");
    const lower = clean.toLowerCase();
    for (const [k, v] of entries.entries()) {
      if (k.toLowerCase() === lower) return v.toString("utf8");
    }
    return undefined;
  };

  const workbookXml = getEntryXml("xl/workbook.xml");
  if (!workbookXml) {
    throw new Error("Invalid or unsupported .xlsx archive");
  }

  const date1904 = /date1904\s*=\s*(?:"1"|'1'|"true"|'true')/i.test(
    workbookXml,
  );

  // Map relationship IDs (rId1 -> xl/worksheets/sheet1.xml)
  const relsXml = getEntryXml("xl/_rels/workbook.xml.rels") || "";
  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]*)\/?\s*>/gi;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const id = getXmlAttr(relMatch[1], "Id");
    const target = getXmlAttr(relMatch[1], "Target");
    if (id && target) {
      const normalizedTarget = target.startsWith("/")
        ? target.replace(/^\/+/, "")
        : `xl/${target.replace(/^\.\//, "")}`;
      relMap.set(id, normalizedTarget);
    }
  }

  const sharedStrings = parseSharedStrings(getEntryXml("xl/sharedStrings.xml"));
  const styles = parseXlsxStyles(getEntryXml("xl/styles.xml"));

  // Extract ordered sheets from <sheets>
  const sheetsBlock =
    workbookXml.match(
      /<(?:\w+:)?sheets\b[^>]*>([\s\S]*?)<\/(?:\w+:)?sheets>/i,
    )?.[1] || workbookXml;

  const sheetTagRegex = /<(?:\w+:)?sheet\b([^>]*)\/?\s*>/gi;
  const sheetDefs: Array<{ name: string; path: string; hidden: boolean }> = [];
  let sm: RegExpExecArray | null;
  let sheetPosition = 1;

  while ((sm = sheetTagRegex.exec(sheetsBlock)) !== null) {
    const attrs = sm[1];
    const name = getXmlAttr(attrs, "name") || `Sheet${sheetPosition}`;
    const state = (getXmlAttr(attrs, "state") || "").toLowerCase();
    const rId =
      getXmlAttr(attrs, "r:id") ||
      getXmlAttr(attrs, "id") ||
      `rId${sheetPosition}`;

    if (state === "veryhidden") {
      sheetPosition++;
      continue;
    }

    const resolvedPath =
      relMap.get(rId) || `xl/worksheets/sheet${sheetPosition}.xml`;
    sheetDefs.push({
      name,
      path: resolvedPath,
      hidden: state === "hidden",
    });
    sheetPosition++;
  }

  // Prefer visible sheets unless all sheets were marked hidden
  const activeDefs = sheetDefs.some((s) => !s.hidden)
    ? sheetDefs.filter((s) => !s.hidden)
    : sheetDefs;

  const parsedSheets: ParsedSheet[] = [];
  for (const def of activeDefs) {
    const sheetXml = getEntryXml(def.path);
    if (!sheetXml) continue;
    parsedSheets.push(
      parseXlsxWorksheet(def.name, sheetXml, sharedStrings, styles, date1904),
    );
  }

  return {
    filename,
    sheets: parsedSheets,
  };
}

/* =========================================================================
   5. Legacy OLE2 Compound Document + BIFF8 (.xls) Parser
   ========================================================================= */

function decodeBiff8String(
  buf: Buffer,
  offset: number,
  charCount: number,
): { text: string; nextOffset: number } {
  if (offset >= buf.length || charCount === 0) {
    return { text: "", nextOffset: offset };
  }
  const flags = buf[offset];
  let ptr = offset + 1;
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExtended = (flags & 0x04) !== 0;
  const hasRichText = (flags & 0x08) !== 0;

  let richRuns = 0;
  if (hasRichText && ptr + 2 <= buf.length) {
    richRuns = buf.readUInt16LE(ptr);
    ptr += 2;
  }
  let extSize = 0;
  if (hasExtended && ptr + 4 <= buf.length) {
    extSize = buf.readUInt32LE(ptr);
    ptr += 4;
  }

  const byteLen = isUtf16 ? charCount * 2 : charCount;
  const end = Math.min(buf.length, ptr + byteLen);
  const text = isUtf16
    ? buf.subarray(ptr, end).toString("utf16le")
    : buf.subarray(ptr, end).toString("latin1");

  ptr = end + richRuns * 4 + extSize;
  return { text, nextOffset: Math.min(buf.length, ptr) };
}

function decodeRkValue(rk: number): number {
  const isMul100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeInt32LE(0, 0);
    tmp.writeInt32LE(rk & 0xfffffffc, 4);
    val = tmp.readDoubleLE(0);
  }
  return isMul100 ? val / 100 : val;
}

function extractOle2WorkbookStream(buffer: Buffer): Buffer | null {
  if (buffer.length < 512) return null;
  const sectorShift = buffer.readUInt16LE(30);
  const miniSectorShift = buffer.readUInt16LE(32);
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (sectorSize < 512 || sectorSize > 65536) return null;

  const numFatSectors = buffer.readUInt32LE(44);
  const firstDirSector = buffer.readUInt32LE(48);
  const miniStreamCutoff = buffer.readUInt32LE(56);
  const firstMiniFatSector = buffer.readUInt32LE(60);
  const numMiniFatSectors = buffer.readUInt32LE(64);
  let difatSector = buffer.readUInt32LE(68);
  const numDifatSectors = buffer.readUInt32LE(72);

  const sectorOffset = (secId: number) => 512 + secId * sectorSize;

  // Collect DIFAT -> FAT sector IDs
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const sec = buffer.readUInt32LE(76 + i * 4);
    if (sec < 0xfffffffe) fatSectorIds.push(sec);
  }

  let difatHops = 0;
  while (
    difatSector < 0xfffffffe &&
    difatHops < numDifatSectors &&
    fatSectorIds.length < numFatSectors
  ) {
    const off = sectorOffset(difatSector);
    if (off + sectorSize > buffer.length) break;
    const entriesPerSec = sectorSize / 4 - 1;
    for (
      let i = 0;
      i < entriesPerSec && fatSectorIds.length < numFatSectors;
      i++
    ) {
      const sec = buffer.readUInt32LE(off + i * 4);
      if (sec < 0xfffffffe) fatSectorIds.push(sec);
    }
    difatSector = buffer.readUInt32LE(off + entriesPerSec * 4);
    difatHops++;
  }

  // Build FAT array
  const intsPerSector = sectorSize / 4;
  const fat: number[] = [];
  for (const fatSec of fatSectorIds) {
    const off = sectorOffset(fatSec);
    if (off + sectorSize > buffer.length) break;
    for (let i = 0; i < intsPerSector; i++) {
      fat.push(buffer.readUInt32LE(off + i * 4));
    }
  }

  const readChain = (startSector: number, maxBytes?: number): Buffer => {
    const chunks: Buffer[] = [];
    let cur = startSector;
    let total = 0;
    const visited = new Set<number>();
    while (cur < 0xfffffffe && !visited.has(cur) && cur < fat.length) {
      visited.add(cur);
      const off = sectorOffset(cur);
      if (off + sectorSize > buffer.length) break;
      chunks.push(buffer.subarray(off, off + sectorSize));
      total += sectorSize;
      if (maxBytes && total >= maxBytes) break;
      cur = fat[cur];
    }
    const merged = Buffer.concat(chunks);
    return maxBytes !== undefined ? merged.subarray(0, maxBytes) : merged;
  };

  const dirStream = readChain(firstDirSector);
  let rootStartSector = 0xffffffff;
  let rootSize = 0;
  let wbStartSector = 0xffffffff;
  let wbSize = 0;

  for (let off = 0; off + 128 <= dirStream.length; off += 128) {
    const nameByteLen = dirStream.readUInt16LE(off + 64);
    if (nameByteLen < 2 || nameByteLen > 64) continue;
    const entryName = dirStream
      .subarray(off, off + nameByteLen - 2)
      .toString("utf16le");
    const objType = dirStream[off + 66];
    const startSec = dirStream.readUInt32LE(off + 116);
    const streamSize = dirStream.readUInt32LE(off + 120);

    if (objType === 5) {
      rootStartSector = startSec;
      rootSize = streamSize;
    } else if (
      objType === 2 &&
      (entryName.toLowerCase() === "workbook" ||
        entryName.toLowerCase() === "book")
    ) {
      wbStartSector = startSec;
      wbSize = streamSize;
    }
  }

  if (wbStartSector === 0xffffffff || wbSize === 0) return null;
  if (wbSize >= miniStreamCutoff) {
    return readChain(wbStartSector, wbSize);
  }

  // Read from MiniStream if smaller than cutoff (4096 bytes)
  if (rootStartSector === 0xffffffff || firstMiniFatSector >= 0xfffffffe) {
    return null;
  }
  const miniStream = readChain(rootStartSector, rootSize);
  const miniFatBuf = readChain(
    firstMiniFatSector,
    numMiniFatSectors * sectorSize,
  );
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) {
    miniFat.push(miniFatBuf.readUInt32LE(i));
  }

  const miniChunks: Buffer[] = [];
  let curMini = wbStartSector;
  let collected = 0;
  const visitedMini = new Set<number>();
  while (
    curMini < 0xfffffffe &&
    !visitedMini.has(curMini) &&
    curMini < miniFat.length &&
    collected < wbSize
  ) {
    visitedMini.add(curMini);
    const mOff = curMini * miniSectorSize;
    if (mOff + miniSectorSize > miniStream.length) break;
    miniChunks.push(miniStream.subarray(mOff, mOff + miniSectorSize));
    collected += miniSectorSize;
    curMini = miniFat[curMini];
  }
  return Buffer.concat(miniChunks).subarray(0, wbSize);
}

function parseBiff8Sst(
  records: Array<{ id: number; data: Buffer }>,
  sstIdx: number,
): string[] {
  const first = records[sstIdx].data;
  if (first.length < 8) return [];
  const uniqueStrings = first.readUInt32LE(4);

  const blocks: Buffer[] = [first];
  let k = sstIdx + 1;
  while (k < records.length && records[k].id === 0x003c) {
    blocks.push(records[k].data);
    k++;
  }

  let blockIdx = 0;
  let pos = 8;

  const ensureBytes = (needed: number): boolean => {
    while (blockIdx < blocks.length && pos >= blocks[blockIdx].length) {
      blockIdx++;
      pos = 0;
    }
    return blockIdx < blocks.length && blocks[blockIdx].length - pos >= needed;
  };

  const readUInt8 = (): number => {
    ensureBytes(1);
    return blocks[blockIdx][pos++];
  };

  const readUInt16 = (): number => {
    ensureBytes(2);
    const v = blocks[blockIdx].readUInt16LE(pos);
    pos += 2;
    return v;
  };

  const readUInt32 = (): number => {
    ensureBytes(4);
    const v = blocks[blockIdx].readUInt32LE(pos);
    pos += 4;
    return v;
  };

  const skipBytes = (count: number) => {
    let rem = count;
    while (rem > 0 && blockIdx < blocks.length) {
      const avail = blocks[blockIdx].length - pos;
      if (avail <= 0) {
        blockIdx++;
        pos = 0;
        continue;
      }
      const step = Math.min(rem, avail);
      pos += step;
      rem -= step;
    }
  };

  const sst: string[] = [];
  for (let s = 0; s < uniqueStrings; s++) {
    if (!ensureBytes(3)) break;
    const charCount = readUInt16();
    let flags = readUInt8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;

    const richRuns = hasRich ? readUInt16() : 0;
    const extBytes = hasExt ? readUInt32() : 0;

    let charsRemaining = charCount;
    const parts: string[] = [];

    while (charsRemaining > 0 && blockIdx < blocks.length) {
      let availBytes = blocks[blockIdx].length - pos;
      if (availBytes <= 0) {
        blockIdx++;
        pos = 0;
        if (blockIdx >= blocks.length || blocks[blockIdx].length === 0) break;
        // First byte of a CONTINUE record inside string data indicates encoding flag!
        flags = blocks[blockIdx][pos++];
        isUtf16 = (flags & 0x01) !== 0;
        availBytes = blocks[blockIdx].length - pos;
      }

      const bytesPerChar = isUtf16 ? 2 : 1;
      const charsHere = Math.min(
        charsRemaining,
        Math.floor(availBytes / bytesPerChar),
      );
      if (charsHere <= 0) break;

      const sliceBytes = charsHere * bytesPerChar;
      const chunk = blocks[blockIdx].subarray(pos, pos + sliceBytes);
      parts.push(
        isUtf16 ? chunk.toString("utf16le") : chunk.toString("latin1"),
      );
      pos += sliceBytes;
      charsRemaining -= charsHere;
    }

    sst.push(parts.join(""));
    skipBytes(richRuns * 4 + extBytes);
  }

  return sst;
}

function parseBiff8XlsBuffer(
  stream: Buffer,
  filename: string,
): ParsedWorkbook {
  const records: Array<{ offset: number; id: number; data: Buffer }> = [];
  let ptr = 0;
  while (ptr + 4 <= stream.length) {
    const id = stream.readUInt16LE(ptr);
    const size = stream.readUInt16LE(ptr + 2);
    const end = Math.min(stream.length, ptr + 4 + size);
    records.push({ offset: ptr, id, data: stream.subarray(ptr + 4, end) });
    ptr = end;
  }

  let sst: string[] = [];
  let date1904 = false;
  const customNumFmts = new Map<number, string>();
  const xfNumFmtIds: number[] = [];
  const boundSheets: Array<{
    name: string;
    bofOffset: number;
    hidden: boolean;
    type: number;
  }> = [];

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.id === 0x0809 && i > 0) {
      // Reached first worksheet BOF after Workbook Globals
      break;
    }
    if (rec.id === 0x0022 && rec.data.length >= 2) {
      date1904 = rec.data.readUInt16LE(0) === 1;
    } else if (rec.id === 0x041e && rec.data.length >= 5) {
      const fmtId = rec.data.readUInt16LE(0);
      const charCount = rec.data.readUInt16LE(2);
      const { text } = decodeBiff8String(rec.data, 4, charCount);
      customNumFmts.set(fmtId, text);
    } else if (rec.id === 0x00e0 && rec.data.length >= 4) {
      xfNumFmtIds.push(rec.data.readUInt16LE(2));
    } else if (rec.id === 0x0085 && rec.data.length >= 8) {
      const bofOffset = rec.data.readUInt32LE(0);
      const visibility = rec.data[4];
      const sheetType = rec.data[5];
      const nameLen = rec.data[6];
      const { text: name } = decodeBiff8String(rec.data, 7, nameLen);
      if (sheetType === 0 && visibility !== 2) {
        boundSheets.push({
          name: name || `Sheet${boundSheets.length + 1}`,
          bofOffset,
          hidden: visibility === 1,
          type: sheetType,
        });
      }
    } else if (rec.id === 0x00fc) {
      sst = parseBiff8Sst(records, i);
    }
  }

  const offsetToRecordIndex = new Map<number, number>();
  records.forEach((r, idx) => offsetToRecordIndex.set(r.offset, idx));

  const targetSheets = boundSheets.some((b) => !b.hidden)
    ? boundSheets.filter((b) => !b.hidden)
    : boundSheets;

  const sheets: ParsedSheet[] = [];

  for (const bs of targetSheets) {
    const startIdx = offsetToRecordIndex.get(bs.bofOffset);
    if (startIdx === undefined) continue;

    const cellMap = new Map<string, string>();
    const mergesRaw: Array<{ r1: number; c1: number; r2: number; c2: number }> =
      [];
    const colWidthMap = new Map<number, number>();
    let maxRowIdx = -1;
    let maxColIdx = -1;
    let pendingFormulaCoord: { r: number; c: number } | null = null;

    const recordCell = (r: number, c: number, val: string) => {
      if (r > maxRowIdx) maxRowIdx = r;
      if (c > maxColIdx) maxColIdx = c;
      if (r < MAX_PREVIEW_ROWS && c < MAX_PREVIEW_COLS && val.trim() !== "") {
        cellMap.set(`${r}:${c}`, val.trim());
      }
    };

    const formatNumWithXf = (num: number, xfIdx: number): string => {
      const numFmtId =
        xfIdx >= 0 && xfIdx < xfNumFmtIds.length ? xfNumFmtIds[xfIdx] : 0;
      return formatExcelNumber(
        num,
        numFmtId,
        customNumFmts.get(numFmtId),
        date1904,
      );
    };

    let depth = 0;
    for (let i = startIdx; i < records.length; i++) {
      const rec = records[i];
      if (rec.id === 0x0809) {
        depth++;
        continue;
      }
      if (rec.id === 0x000a) {
        depth--;
        if (depth <= 0) break;
        continue;
      }
      if (depth !== 1) continue;

      const d = rec.data;
      if (rec.id === 0x007d && d.length >= 6) {
        // COLINFO
        const cFirst = d.readUInt16LE(0);
        const cLast = d.readUInt16LE(2);
        const width256 = d.readUInt16LE(4);
        if (cLast >= cFirst && cLast - cFirst < 200) {
          for (let c = cFirst; c <= cLast; c++) {
            colWidthMap.set(c, width256 / 256);
          }
        }
      } else if (rec.id === 0x00fd && d.length >= 10) {
        // LABELSST
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const sstIdx = d.readUInt32LE(6);
        recordCell(r, c, sst[sstIdx] ?? "");
      } else if ((rec.id === 0x0204 || rec.id === 0x00d6) && d.length >= 9) {
        // LABEL / RSTRING
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const sLen = d.readUInt16LE(6);
        const { text } = decodeBiff8String(d, 8, sLen);
        recordCell(r, c, text);
      } else if (rec.id === 0x0203 && d.length >= 14) {
        // NUMBER
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        const num = d.readDoubleLE(6);
        recordCell(r, c, formatNumWithXf(num, xf));
      } else if (rec.id === 0x027e && d.length >= 10) {
        // RK
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        const num = decodeRkValue(d.readInt32LE(6));
        recordCell(r, c, formatNumWithXf(num, xf));
      } else if (rec.id === 0x00bd && d.length >= 10) {
        // MULRK
        const r = d.readUInt16LE(0);
        const firstCol = d.readUInt16LE(2);
        const lastCol = d.readUInt16LE(d.length - 2);
        let pos = 4;
        for (let c = firstCol; c <= lastCol && pos + 6 <= d.length - 2; c++) {
          const xf = d.readUInt16LE(pos);
          const num = decodeRkValue(d.readInt32LE(pos + 2));
          recordCell(r, c, formatNumWithXf(num, xf));
          pos += 6;
        }
      } else if (rec.id === 0x0205 && d.length >= 8) {
        // BOOLERR
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const val = d[6];
        const isErr = d[7] === 1;
        recordCell(r, c, isErr ? "#ERR!" : val ? "TRUE" : "FALSE");
      } else if (rec.id === 0x0006 && d.length >= 14) {
        // FORMULA
        const r = d.readUInt16LE(0);
        const c = d.readUInt16LE(2);
        const xf = d.readUInt16LE(4);
        pendingFormulaCoord = null;
        if (d[12] === 0xff && d[13] === 0xff) {
          const resType = d[6];
          if (resType === 0) {
            pendingFormulaCoord = { r, c };
          } else if (resType === 1) {
            recordCell(r, c, d[8] ? "TRUE" : "FALSE");
          } else if (resType === 2) {
            recordCell(r, c, "#ERR!");
          }
        } else {
          const num = d.readDoubleLE(6);
          recordCell(r, c, formatNumWithXf(num, xf));
        }
      } else if (rec.id === 0x0207 && pendingFormulaCoord && d.length >= 3) {
        // STRING following FORMULA
        const sLen = d.readUInt16LE(0);
        const { text } = decodeBiff8String(d, 2, sLen);
        recordCell(pendingFormulaCoord.r, pendingFormulaCoord.c, text);
        pendingFormulaCoord = null;
      } else if (rec.id === 0x00e5 && d.length >= 2) {
        // MERGECELLS
        const count = d.readUInt16LE(0);
        for (let m = 0; m < count && 2 + (m + 1) * 8 <= d.length; m++) {
          const base = 2 + m * 8;
          mergesRaw.push({
            r1: d.readUInt16LE(base),
            r2: d.readUInt16LE(base + 2),
            c1: d.readUInt16LE(base + 4),
            c2: d.readUInt16LE(base + 6),
          });
        }
      }
    }

    sheets.push(
      normalizeSheetGrid({
        name: bs.name,
        cellMap,
        maxRowIdx,
        maxColIdx,
        mergesRaw,
        colWidthMap,
      }),
    );
  }

  return { filename, sheets };
}

/* =========================================================================
   6. XML Spreadsheet 2003, HTML-as-XLS & RFC 4180 CSV/TSV Parsers
   ========================================================================= */

function parseXmlSpreadsheet2003(
  xml: string,
  filename: string,
): ParsedWorkbook {
  const sheets: ParsedSheet[] = [];
  const wsRegex =
    /<(?:\w+:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Worksheet>/gi;
  let wm: RegExpExecArray | null;
  let sheetIdx = 1;

  while ((wm = wsRegex.exec(xml)) !== null) {
    const name =
      getXmlAttr(wm[1], "ss:Name") ||
      getXmlAttr(wm[1], "Name") ||
      `Sheet${sheetIdx++}`;

    const cellMap = new Map<string, string>();
    const mergesRaw: Array<{ r1: number; c1: number; r2: number; c2: number }> =
      [];
    let maxRowIdx = -1;
    let maxColIdx = -1;

    const rowRegex = /<(?:\w+:)?Row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Row>/gi;
    let rm: RegExpExecArray | null;
    let curRow = 0;

    while ((rm = rowRegex.exec(wm[2])) !== null) {
      const rIdxAttr = getXmlAttr(rm[1], "ss:Index") || getXmlAttr(rm[1], "Index");
      if (rIdxAttr) curRow = parseInt(rIdxAttr, 10) - 1;
      if (curRow > maxRowIdx) maxRowIdx = curRow;

      const cellRegex =
        /<(?:\w+:)?Cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Cell>)/gi;
      let cm: RegExpExecArray | null;
      let curCol = 0;

      while ((cm = cellRegex.exec(rm[2])) !== null) {
        const cIdxAttr =
          getXmlAttr(cm[1], "ss:Index") || getXmlAttr(cm[1], "Index");
        if (cIdxAttr) curCol = parseInt(cIdxAttr, 10) - 1;

        const mergeAcross = parseInt(
          getXmlAttr(cm[1], "ss:MergeAcross") || "0",
          10,
        );
        const mergeDown = parseInt(
          getXmlAttr(cm[1], "ss:MergeDown") || "0",
          10,
        );

        const dataMatch = (cm[2] || "").match(
          /<(?:\w+:)?Data\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Data>/i,
        );
        const text = dataMatch
          ? decodeXmlText(dataMatch[1].replace(/<[^>]+>/g, ""))
          : "";

        if (curCol > maxColIdx) maxColIdx = curCol;
        if (
          curRow < MAX_PREVIEW_ROWS &&
          curCol < MAX_PREVIEW_COLS &&
          text.trim() !== ""
        ) {
          cellMap.set(`${curRow}:${curCol}`, text.trim());
        }

        if (mergeAcross > 0 || mergeDown > 0) {
          mergesRaw.push({
            r1: curRow,
            c1: curCol,
            r2: curRow + mergeDown,
            c2: curCol + mergeAcross,
          });
        }

        curCol += 1 + mergeAcross;
      }

      curRow++;
    }

    sheets.push(
      normalizeSheetGrid({
        name,
        cellMap,
        maxRowIdx,
        maxColIdx,
        mergesRaw,
        colWidthMap: new Map(),
      }),
    );
  }

  return { filename, sheets };
}

function parseHtmlTableAsWorkbook(
  html: string,
  filename: string,
): ParsedWorkbook {
  const sheets: ParsedSheet[] = [];
  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm: RegExpExecArray | null;
  let idx = 1;

  while ((tm = tableRegex.exec(html)) !== null) {
    const rows: string[][] = [];
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trm: RegExpExecArray | null;

    while ((trm = trRegex.exec(tm[1])) !== null && rows.length < MAX_PREVIEW_ROWS) {
      const row: string[] = [];
      const tdRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
      let tdm: RegExpExecArray | null;
      while (
        (tdm = tdRegex.exec(trm[1])) !== null &&
        row.length < MAX_PREVIEW_COLS
      ) {
        const cleanText = decodeXmlText(
          tdm[1]
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/[ \t]+/g, " "),
        ).trim();
        row.push(cleanText);
      }
      if (row.length > 0) rows.push(row);
    }

    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (rows.length > 0 && maxCols > 0) {
      const normalized = rows.map((r) =>
        r.length < maxCols
          ? [...r, ...new Array(maxCols - r.length).fill("")]
          : r,
      );
      sheets.push({
        name: `Table ${idx++}`,
        rows: normalized,
        totalRows: normalized.length,
        totalCols: maxCols,
      });
    }
  }

  return { filename, sheets };
}

function detectDelimiter(sample: string, filename: string): string {
  if (/\.tsv$/i.test(filename)) return "\t";
  const firstLine = sample.split(/\r?\n/).find((l) => l.trim().length > 0) || "";
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  if (tabs > commas && tabs >= semis) return "\t";
  if (semis > commas) return ";";
  return ",";
}

function parseDelimitedText(text: string, filename: string): ParsedWorkbook {
  const clean = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(clean.slice(0, 4096), filename);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      if (currentRow.length < MAX_PREVIEW_COLS) {
        currentRow.push(currentCell.trim());
      }
      currentCell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      if (currentRow.length < MAX_PREVIEW_COLS) {
        currentRow.push(currentCell.trim());
      }
      if (currentRow.some((c) => c !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = "";
      if (rows.length >= MAX_PREVIEW_ROWS) break;
    } else {
      currentCell += ch;
    }
  }

  if (currentCell !== "" || currentRow.length > 0) {
    if (currentRow.length < MAX_PREVIEW_COLS) {
      currentRow.push(currentCell.trim());
    }
    if (currentRow.some((c) => c !== "")) {
      rows.push(currentRow);
    }
  }

  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const normalizedRows = rows.map((r) =>
    r.length < maxCols ? [...r, ...new Array(maxCols - r.length).fill("")] : r,
  );

  const sheetName =
    filename.replace(/\.(?:csv|tsv|txt)$/i, "").slice(0, 31) || "Sheet1";

  return {
    filename,
    sheets:
      normalizedRows.length > 0
        ? [
            {
              name: sheetName,
              rows: normalizedRows,
              totalRows: normalizedRows.length,
              totalCols: maxCols,
            },
          ]
        : [],
  };
}

/* =========================================================================
   7. Unified Entry Point
   ========================================================================= */

export function parseSpreadsheetBuffer(
  arrayBuffer: ArrayBuffer | Buffer,
  filename = "Spreadsheet.xlsx",
): ParsedWorkbook {
  const buf = Buffer.isBuffer(arrayBuffer)
    ? arrayBuffer
    : Buffer.from(arrayBuffer);

  if (buf.length === 0) {
    return { filename, sheets: [] };
  }

  // 1. PKZIP magic bytes (0x50 0x4B 0x03 0x04) -> .xlsx / .xlsm
  if (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  ) {
    return parseXlsxBuffer(buf, filename);
  }

  // 2. OLE2 Compound Document magic bytes (D0 CF 11 E0 A1 B1 1A E1) -> Legacy BIFF8 .xls
  if (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0
  ) {
    const wbStream = extractOle2WorkbookStream(buf);
    if (!wbStream) {
      throw new Error("Unable to locate Workbook stream in .xls document");
    }
    return parseBiff8XlsBuffer(wbStream, filename);
  }

  // 3. Text-based spreadsheets: XML Spreadsheet 2003, HTML-as-XLS, or CSV/TSV
  const text =
    buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
      ? buf.subarray(2).toString("utf16le")
      : buf.toString("utf8");

  const head = text.slice(0, 1024).trimStart();
  if (/<(?:\w+:)?Workbook\b/i.test(head) || /urn:schemas-microsoft-com:office:spreadsheet/i.test(head)) {
    return parseXmlSpreadsheet2003(text, filename);
  }

  if (/<table\b/i.test(head) || /<!DOCTYPE\s+html/i.test(head) || /<html\b/i.test(head)) {
    return parseHtmlTableAsWorkbook(text, filename);
  }

  return parseDelimitedText(text, filename);
}
