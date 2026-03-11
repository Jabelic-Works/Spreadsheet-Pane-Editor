export const SHEETS_MATCH_PATTERNS = [
  "https://docs.google.com/spreadsheets/*"
] as const;

export const SHEETS_HOST = "docs.google.com";
export const SHEETS_PATH_PREFIX = "/spreadsheets";

export const SHEETS_GRID_SELECTORS = [
  "#waffle-grid",
  ".grid4-inner-container",
  "#waffle-grid-container"
] as const;

export const GRID_FOCUS_SELECTORS = [
  "#waffle-grid-container .grid4-inner-container",
  "#waffle-grid .grid4-inner-container",
  "#waffle-grid",
  "#waffle-grid-container",
  ".grid4-inner-container"
] as const;

export const SHEETS_HEADER_SELECTORS = [
  "#waffle-grid-row-headers",
  "#waffle-grid-column-headers",
  "#waffle-grid-row-header",
  "#waffle-grid-column-header"
] as const;

export const SHEETS_FORMULA_SELECTORS = [
  "#waffle-rich-text-editor[contenteditable=\"true\"]",
  "#waffle-rich-text-editor",
  "#t-formula-bar-input [contenteditable=\"true\"]",
  "#t-formula-bar-input .cell-input[contenteditable=\"true\"]",
  "#t-formula-bar-input textarea",
  "#t-formula-bar-input input",
  "[aria-label*=\"数式\"] [contenteditable=\"true\"]",
  "[aria-label*=\"Formula\"] [contenteditable=\"true\"]",
  ".cell-input[contenteditable=\"true\"]",
  ".cell-input"
] as const;

export const ACTIVE_CELL_SELECTORS = [
  "[role=\"gridcell\"][aria-selected=\"true\"]",
  "[aria-selected=\"true\"][role=\"gridcell\"]",
  ".active-cell",
  ".active-cell-border",
  ".activeCell"
] as const;

export const PANE_SYNC_RETRY_DELAYS_MS = [120, 260, 420] as const;
export const FOCUS_RETRY_DELAYS_MS = [120, 280] as const;
export const SET_VALUE_RETRY_DELAYS_MS = [80, 160, 240] as const;
export const DOM_CACHE_TTL_MS = 250;

export function isSupportedSheetsPage(
  locationLike: Pick<Location, "host" | "pathname"> = window.location
): boolean {
  return (
    locationLike.host === SHEETS_HOST &&
    locationLike.pathname.startsWith(SHEETS_PATH_PREFIX)
  );
}
