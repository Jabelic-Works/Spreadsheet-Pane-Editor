type PaneRefs = {
  host: HTMLDivElement;
  root: ShadowRoot;
  container: HTMLDivElement;
  title: HTMLDivElement;
  textarea: HTMLTextAreaElement;
  saveButton: HTMLButtonElement;
  cancelButton: HTMLButtonElement;
};

type EditorConfig = {
  enabledHosts: string[];
  gridRootSelectors: string[];
  cellSelectors: string[];
  debug: boolean;
};

type OpenPaneOptions = {
  syncSheetsValue?: boolean;
  config?: EditorConfig;
};

const PANE_HOST_ID = "sp-editor-pane-host";
const PANE_CONTAINER_ID = "sp-editor-pane";
const CONFIG_STORAGE_KEY = "sp-editor-config";
const DEBUG_QUERY_PARAM = "sp-editor-debug";
const DEBUG_DATASET_KEY = "spEditorDebug";
const SHEETS_HOST = "docs.google.com";
const SHEETS_PATH_PREFIX = "/spreadsheets";
const SHEETS_GRID_SELECTORS = [
  "#waffle-grid",
  ".grid4-inner-container",
  "#waffle-grid-container"
];
const SHEETS_HEADER_SELECTORS = [
  "#waffle-grid-row-headers",
  "#waffle-grid-column-headers",
  "#waffle-grid-row-header",
  "#waffle-grid-column-header"
];
const SHEETS_FORMULA_SELECTORS = [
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
];
const SHEETS_EDITABLE_SELECTORS = SHEETS_FORMULA_SELECTORS;

const DEFAULT_CONFIG: EditorConfig = {
  enabledHosts: [],
  gridRootSelectors: [
    "[role=\"grid\"]",
    "[role=\"treegrid\"]",
    "[data-sheet]",
    "[data-spreadsheet]",
    ".spreadsheet",
    ".sheet",
    ".grid",
    ".grid-root"
  ],
  cellSelectors: ["[role=\"gridcell\"]", "[data-cell]", ".grid-cell", ".cell"],
  debug: false
};

let paneRefs: PaneRefs | null = null;
let activeCell: HTMLElement | null = null;
let isComposing = false;
let activeCellKind: "cell" | "sheets" = "cell";
let isPaneDirty = false;
let paneSessionId = 0;
let lastConfig: EditorConfig | null = null;
let lastSheetsGridTarget: HTMLElement | null = null;
let lastPointerPosition: { x: number; y: number } | null = null;
let suppressNextPointer = false;

function parseStoredConfig(): Partial<EditorConfig> {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as Partial<EditorConfig>;
    }
  } catch (error) {
    console.warn("[sp-editor] Failed to parse config:", error);
  }
  return {};
}

function resolveList(value: unknown, fallback: string[]): string[] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (Array.isArray(value)) {
    return value.map(String).map((item) => item.trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  return fallback;
}

function readDebugOverride(): boolean | null {
  const datasetValue = document.documentElement.dataset[DEBUG_DATASET_KEY];
  if (datasetValue) {
    const normalized = datasetValue.trim().toLowerCase();
    if (normalized === "1" || normalized === "true") {
      return true;
    }
    if (normalized === "0" || normalized === "false") {
      return false;
    }
  }

  const queryValue = new URLSearchParams(location.search).get(DEBUG_QUERY_PARAM);
  if (queryValue) {
    const normalized = queryValue.trim().toLowerCase();
    if (normalized === "1" || normalized === "true") {
      return true;
    }
    if (normalized === "0" || normalized === "false") {
      return false;
    }
  }

  return null;
}

function loadConfig(): EditorConfig {
  const stored = parseStoredConfig();
  const debugOverride = readDebugOverride();
  const storedDebug =
    typeof stored.debug === "boolean" ? stored.debug : DEFAULT_CONFIG.debug;
  return {
    enabledHosts: resolveList(
      stored.enabledHosts,
      DEFAULT_CONFIG.enabledHosts
    ),
    gridRootSelectors: resolveList(
      stored.gridRootSelectors,
      DEFAULT_CONFIG.gridRootSelectors
    ),
    cellSelectors: resolveList(
      stored.cellSelectors,
      DEFAULT_CONFIG.cellSelectors
    ),
    debug: debugOverride ?? storedDebug
  };
}

function logDebug(config: EditorConfig, message: string, detail?: unknown): void {
  if (!config.debug) {
    return;
  }
  if (detail === undefined) {
    console.info(`[sp-editor] ${message}`);
    return;
  }
  console.info(`[sp-editor] ${message}`, detail);
}

function findClosestBySelectors(
  target: HTMLElement,
  selectors: string[]
): HTMLElement | null {
  for (const selector of selectors) {
    const match = target.closest<HTMLElement>(selector);
    if (match) {
      return match;
    }
  }
  return null;
}

function isElementVisible(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function queryVisibleBySelectors(selectors: string[]): HTMLElement | null {
  const seen = new Set<HTMLElement>();
  for (const selector of selectors) {
    const matches = Array.from(
      document.querySelectorAll<HTMLElement>(selector)
    );
    for (const match of matches) {
      if (seen.has(match)) {
        continue;
      }
      seen.add(match);
      if (isElementVisible(match)) {
        return match;
      }
    }
  }
  for (const element of seen) {
    return element;
  }
  return null;
}

function queryEditableBySelectors(
  selectors: string[],
  config?: EditorConfig
): HTMLElement | HTMLInputElement | HTMLTextAreaElement | null {
  const candidates: HTMLElement[] = [];
  for (const selector of selectors) {
    const matches = Array.from(
      document.querySelectorAll<HTMLElement>(selector)
    );
    for (const match of matches) {
      if (!candidates.includes(match)) {
        candidates.push(match);
      }
    }
  }

  for (const candidate of candidates) {
    const resolved = resolveEditableElement(candidate);
    if (resolved && isElementVisible(resolved)) {
      return resolved;
    }
  }

  for (const candidate of candidates) {
    const resolved = resolveEditableElement(candidate);
    if (resolved) {
      return resolved;
    }
  }

  if (config?.debug) {
    logDebug(
      config,
      "Sheets formula input candidates",
      candidates.map((candidate) => describeElement(candidate))
    );
  }
  return null;
}

function resolveEditableElement(
  element: HTMLElement
): HTMLElement | HTMLInputElement | HTMLTextAreaElement | null {
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element;
  }
  if (element.isContentEditable || element.getAttribute("role") === "textbox") {
    return element;
  }
  const descendant = element.querySelector<HTMLElement>(
    "input, textarea, [contenteditable=\"true\"], [role=\"textbox\"]"
  );
  if (descendant) {
    return descendant;
  }
  return null;
}

function getSheetsEditableCandidates(
  config?: EditorConfig
): Array<HTMLElement | HTMLInputElement | HTMLTextAreaElement> {
  const candidates: HTMLElement[] = [];
  for (const selector of SHEETS_EDITABLE_SELECTORS) {
    const matches = Array.from(
      document.querySelectorAll<HTMLElement>(selector)
    );
    for (const match of matches) {
      if (!candidates.includes(match)) {
        candidates.push(match);
      }
    }
  }

  const resolved: Array<
    HTMLElement | HTMLInputElement | HTMLTextAreaElement
  > = [];
  for (const candidate of candidates) {
    const editable = resolveEditableElement(candidate);
    if (editable && !resolved.includes(editable)) {
      resolved.push(editable);
    }
  }

  if (config?.debug) {
    logDebug(
      config,
      "Sheets editable candidates",
      resolved.map((item) =>
        item instanceof HTMLElement ? describeElement(item) : {}
      )
    );
  }

  return resolved;
}

type SheetsEditable = HTMLElement | HTMLInputElement | HTMLTextAreaElement;

function scoreSheetsCandidate(candidate: SheetsEditable): number {
  let score = 0;
  if (candidate instanceof HTMLElement && isElementVisible(candidate)) {
    score += 100;
  }
  const active = document.activeElement;
  if (active && candidate instanceof HTMLElement) {
    if (candidate === active || candidate.contains(active)) {
      score += 60;
    }
  }
  if (candidate instanceof HTMLElement) {
    if (candidate.id === "waffle-rich-text-editor") {
      score += 30;
    }
    if (candidate.closest("#t-formula-bar-input")) {
      score += 20;
    }
    if (candidate.getAttribute("role") === "textbox") {
      score += 10;
    }
  }
  return score;
}

function selectBestSheetsCandidate(
  candidates: SheetsEditable[]
): SheetsEditable | null {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort(
    (a, b) => scoreSheetsCandidate(b) - scoreSheetsCandidate(a)
  );
  return sorted[0];
}

function applyValueToEditable(
  input: SheetsEditable,
  value: string,
  config?: EditorConfig
): boolean {
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement
  ) {
    input.focus();
    input.value = value;
    fireInputEvents(input, value, "insertText");
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", bubbles: true })
    );
    input.blur();
    if (config?.debug) {
      logDebug(config, "Sheets value applied to input", {
        value,
        current: input.value
      });
    }
    return true;
  }

  if (input.isContentEditable) {
    input.focus();
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(input);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const didSelect = document.execCommand?.("selectAll");
    const normalized = value.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    let didExec = false;
    let didLineBreak = false;
    const hasMultiline = lines.length > 1;

    if (!hasMultiline) {
      didExec = Boolean(document.execCommand?.("insertText", false, normalized));
      if (!didExec) {
        input.innerText = normalized;
      }
      fireInputEvents(
        input,
        normalized,
        didExec ? "insertText" : "insertFromPaste"
      );
    } else {
      let insertOk = true;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const lineOk = Boolean(
          document.execCommand?.("insertText", false, line)
        );
        insertOk = insertOk && lineOk;
        if (i < lines.length - 1) {
          const lineBreakOk = Boolean(document.execCommand?.("insertLineBreak"));
          didLineBreak = didLineBreak || lineBreakOk;
          if (!lineBreakOk) {
            input.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                altKey: true,
                bubbles: true
              })
            );
            input.dispatchEvent(
              new KeyboardEvent("keyup", {
                key: "Enter",
                altKey: true,
                bubbles: true
              })
            );
          }
        }
      }
      if (!insertOk) {
        input.innerText = normalized;
      }
      fireInputEvents(input, normalized, "insertFromPaste");
      didExec = insertOk;
    }
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", bubbles: true })
    );
    input.blur();
    if (config?.debug) {
      logDebug(config, "Sheets value applied to contenteditable", {
        value,
        didSelect,
        didExec,
        didLineBreak,
        current: input.innerText ?? input.textContent ?? ""
      });
    }
    return true;
  }

  return false;
}

function isGoogleSheets(): boolean {
  return (
    location.host === SHEETS_HOST &&
    location.pathname.startsWith(SHEETS_PATH_PREFIX)
  );
}

function findSheetsGridTarget(target: HTMLElement): HTMLElement | null {
  const headerHit = findClosestBySelectors(target, SHEETS_HEADER_SELECTORS);
  if (headerHit) {
    return null;
  }
  return findClosestBySelectors(target, SHEETS_GRID_SELECTORS);
}

function findSheetsFormulaInput(
  config?: EditorConfig
): HTMLElement | HTMLInputElement | null {
  const element = queryEditableBySelectors(SHEETS_FORMULA_SELECTORS, config);
  if (!element) {
    if (config) {
      logDebug(config, "Sheets formula input not found");
    }
    return null;
  }
  return element;
}

function isSheetsEditableTarget(target: HTMLElement | null): boolean {
  if (!target) {
    return false;
  }
  return Boolean(findClosestBySelectors(target, SHEETS_EDITABLE_SELECTORS));
}

function describeElement(element: HTMLElement): Record<string, unknown> {
  const rect = element.getBoundingClientRect();
  return {
    tag: element.tagName,
    id: element.id,
    className: element.className,
    role: element.getAttribute("role"),
    isContentEditable: element.isContentEditable,
    ariaLabel: element.getAttribute("aria-label"),
    dataValue: element.getAttribute("data-value"),
    text: element.innerText ?? element.textContent ?? "",
    rect: { width: rect.width, height: rect.height }
  };
}

function normalizeSheetsText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\n$/, "");
}

function getSheetsGridFocusTarget(): HTMLElement | null {
  const selectors = [
    "#waffle-grid-container .grid4-inner-container",
    "#waffle-grid .grid4-inner-container",
    "#waffle-grid",
    "#waffle-grid-container",
    ".grid4-inner-container"
  ];
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element) {
      return element;
    }
  }
  return null;
}

function focusSheetsGrid(config?: EditorConfig): boolean {
  const gridTarget = getSheetsGridFocusTarget();
  if (!gridTarget) {
    if (config?.debug) {
      logDebug(config, "Grid focus target not found");
    }
    return false;
  }
  if (!gridTarget.hasAttribute("tabindex")) {
    gridTarget.setAttribute("tabindex", "-1");
  }
  try {
    gridTarget.focus({ preventScroll: true });
  } catch {
    gridTarget.focus();
  }
  if (config?.debug) {
    logDebug(config, "Grid focused", describeElement(gridTarget));
  }
  return true;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function findActiveSheetsCellRect(config?: EditorConfig): DOMRect | null {
  const scopeSelector = SHEETS_GRID_SELECTORS.join(", ");
  const selectors = [
    "[role=\"gridcell\"][aria-selected=\"true\"]",
    "[aria-selected=\"true\"][role=\"gridcell\"]",
    ".active-cell",
    ".active-cell-border",
    ".activeCell"
  ];
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
      continue;
    }
    if (!element.closest(scopeSelector)) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return rect;
    }
  }
  if (config?.debug) {
    logDebug(config, "Active Sheets cell rect not found");
  }
  return null;
}

function findCellRectFromPoint(
  x: number,
  y: number,
  config?: EditorConfig
): DOMRect | null {
  const element = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!element) {
    return null;
  }
  if (findClosestBySelectors(element, SHEETS_HEADER_SELECTORS)) {
    return null;
  }
  const resolvedConfig = config ?? lastConfig ?? DEFAULT_CONFIG;
  const match = findCellElement(element, resolvedConfig.cellSelectors);
  if (!match) {
    return null;
  }
  const rect = match.cell.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return rect;
}

function focusPaneFromSheetsSelection(config: EditorConfig): void {
  const refs = ensurePane();
  const gridTarget = lastSheetsGridTarget ?? getSheetsGridFocusTarget();
  if (gridTarget) {
    activeCell = gridTarget;
    activeCellKind = "sheets";
  }
  if (!isPaneDirty) {
    const latest = getSheetsValue(config);
    if (latest !== null && refs.textarea.value !== latest) {
      refs.textarea.value = latest;
    }
  }
  refs.container.dataset.open = "true";
  refs.textarea.focus();
  refs.textarea.setSelectionRange(refs.textarea.value.length, refs.textarea.value.length);
  if (config.debug) {
    logDebug(config, "Pane focus restored from Sheets", {
      isPaneDirty,
      hasGridTarget: Boolean(gridTarget)
    });
  }
}

function dispatchGridActivation(config?: EditorConfig): void {
  const gridTarget = lastSheetsGridTarget ?? getSheetsGridFocusTarget();
  if (!gridTarget) {
    return;
  }
  const rect = gridTarget.getBoundingClientRect();
  const baseX = lastPointerPosition?.x ?? rect.left + Math.min(rect.width / 2, 8);
  const baseY = lastPointerPosition?.y ?? rect.top + Math.min(rect.height / 2, 8);
  const anchorRect =
    findActiveSheetsCellRect(config) ?? findCellRectFromPoint(baseX, baseY, config);
  let x = baseX;
  let y = baseY;
  if (anchorRect) {
    const rowHeight = Math.max(anchorRect.height, 18);
    x = anchorRect.left + Math.min(anchorRect.width / 2, 12);
    y = anchorRect.top + rowHeight + Math.min(anchorRect.height / 2, 12);
  } else if (lastPointerPosition) {
    y = baseY + 22;
  }
  x = clampValue(x, rect.left + 2, rect.right - 2);
  y = clampValue(y, rect.top + 2, rect.bottom - 2);
  suppressNextPointer = true;
  const mouseDown = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0
  });
  const mouseUp = new MouseEvent("mouseup", {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0
  });
  const click = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0
  });
  gridTarget.dispatchEvent(mouseDown);
  gridTarget.dispatchEvent(mouseUp);
  gridTarget.dispatchEvent(click);
  if (config?.debug) {
    logDebug(config, "Grid activation dispatched", { x, y });
  }
}

function restoreSheetsNavigationFocus(config?: EditorConfig): void {
  blurSheetsEditors(config);
  focusSheetsGrid(config);
  dispatchGridActivation(config);
}

function scheduleSheetsFocusRestore(config?: EditorConfig): void {
  restoreSheetsNavigationFocus(config);
  const delays = [60, 140, 260, 420];
  for (const delayMs of delays) {
    setTimeout(() => restoreSheetsNavigationFocus(config), delayMs);
  }
}

function blurSheetsEditors(config?: EditorConfig): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && typeof active.blur === "function") {
    active.blur();
  }
  const candidates = getSheetsEditableCandidates(config);
  for (const candidate of candidates) {
    if (candidate instanceof HTMLElement && typeof candidate.blur === "function") {
      candidate.blur();
    }
  }
}

function fireInputEvents(
  target: HTMLElement,
  value: string,
  inputType: "insertText" | "insertFromPaste" = "insertText"
): void {
  const beforeInput = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType,
    data: value
  });
  target.dispatchEvent(beforeInput);
  target.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType,
      data: value
    })
  );
  target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

function getSheetsValue(config?: EditorConfig): string | null {
  const input = findSheetsFormulaInput(config);
  if (!input) {
    return null;
  }
  if (config?.debug) {
    logDebug(config, "Sheets formula input resolved", describeElement(input));
  }
  if (
    input instanceof HTMLInputElement ||
    input instanceof HTMLTextAreaElement
  ) {
    return normalizeSheetsText(input.value);
  }
  const text = input.innerText ?? input.textContent ?? "";
  if (text.trim() === "") {
    const dataValue = input.getAttribute("data-value");
    return dataValue ? normalizeSheetsText(dataValue) : "";
  }
  return normalizeSheetsText(text);
}

function isSheetsEditing(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) {
    return false;
  }
  if (active.closest("#t-formula-bar-input")) {
    return true;
  }
  if (
    active.matches(
      ".cell-input, #waffle-rich-text-editor, [contenteditable=\"true\"]"
    )
  ) {
    return true;
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function setSheetsValue(
  value: string,
  config?: EditorConfig
): Promise<boolean> {
  const maxAttempts = 4;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const current = getSheetsValue(config);
    if (current === value) {
      return true;
    }

    const inputs = getSheetsEditableCandidates(config);
    const target = selectBestSheetsCandidate(inputs);
    if (!target) {
      if (config?.debug) {
        logDebug(config, "Sheets editable target not found");
      }
      await delay(80 * (attempt + 1));
      continue;
    }

    applyValueToEditable(target, value, config);

    await delay(60);
    const latest = getSheetsValue(config);
    if (latest === value) {
      return true;
    }
  }

  if (config?.debug) {
    logDebug(config, "Sheets value verify failed", {
      expected: value,
      actual: getSheetsValue(config)
    });
  }
  return false;
}

function ensurePane(): PaneRefs {
  if (paneRefs && document.contains(paneRefs.host)) {
    return paneRefs;
  }

  let host = document.getElementById(PANE_HOST_ID) as HTMLDivElement | null;
  if (!host) {
    host = document.createElement("div");
    host.id = PANE_HOST_ID;
    document.body.appendChild(host);
  }

  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const existingContainer = root.getElementById(PANE_CONTAINER_ID);
  if (existingContainer) {
    paneRefs = {
      host,
      root,
      container: existingContainer as HTMLDivElement,
      title: root.getElementById("sp-editor-title") as HTMLDivElement,
      textarea: root.getElementById("sp-editor-textarea") as HTMLTextAreaElement,
      saveButton: root.getElementById("sp-editor-save") as HTMLButtonElement,
      cancelButton: root.getElementById("sp-editor-cancel") as HTMLButtonElement
    };
    return paneRefs;
  }

  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    #${PANE_CONTAINER_ID} {
      position: fixed;
      top: 0;
      right: 0;
      width: 360px;
      height: 100%;
      display: none;
      flex-direction: column;
      background: #ffffff;
      border-left: 1px solid #e2e2e2;
      box-shadow: -6px 0 18px rgba(0, 0, 0, 0.08);
      font-family: system-ui, -apple-system, sans-serif;
      color: #111111;
      z-index: 2147483647;
    }

    #${PANE_CONTAINER_ID}[data-open="true"] {
      display: flex;
    }

    .sp-editor-header {
      padding: 12px 16px;
      border-bottom: 1px solid #ececec;
      font-weight: 600;
      font-size: 14px;
    }

    .sp-editor-body {
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
    }

    .sp-editor-textarea {
      flex: 1;
      width: 100%;
      min-height: 160px;
      resize: vertical;
      border: 1px solid #d0d0d0;
      border-radius: 6px;
      padding: 10px;
      font-size: 13px;
      line-height: 1.4;
      font-family: inherit;
      color: inherit;
    }

    .sp-editor-footer {
      padding: 12px 16px;
      border-top: 1px solid #ececec;
      display: flex;
      gap: 8px;
      justify-content: flex-end;
    }

    .sp-editor-button {
      border: 1px solid #d0d0d0;
      background: #f7f7f7;
      color: #111111;
      border-radius: 6px;
      padding: 8px 12px;
      font-size: 12px;
      cursor: pointer;
    }

    .sp-editor-button.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
  `;

  const container = document.createElement("div");
  container.id = PANE_CONTAINER_ID;
  container.dataset.open = "false";
  container.setAttribute("role", "region");
  container.setAttribute("aria-label", "Cell editor pane");

  const header = document.createElement("div");
  header.className = "sp-editor-header";
  const title = document.createElement("div");
  title.id = "sp-editor-title";
  title.textContent = "Cell Editor";
  header.appendChild(title);

  const body = document.createElement("div");
  body.className = "sp-editor-body";
  const textarea = document.createElement("textarea");
  textarea.id = "sp-editor-textarea";
  textarea.className = "sp-editor-textarea";
  textarea.spellcheck = true;
  textarea.rows = 6;
  body.appendChild(textarea);

  const footer = document.createElement("div");
  footer.className = "sp-editor-footer";
  const cancelButton = document.createElement("button");
  cancelButton.id = "sp-editor-cancel";
  cancelButton.className = "sp-editor-button";
  cancelButton.type = "button";
  cancelButton.textContent = "Cancel";
  const saveButton = document.createElement("button");
  saveButton.id = "sp-editor-save";
  saveButton.className = "sp-editor-button primary";
  saveButton.type = "button";
  saveButton.textContent = "Save";
  footer.appendChild(cancelButton);
  footer.appendChild(saveButton);

  container.appendChild(header);
  container.appendChild(body);
  container.appendChild(footer);
  root.appendChild(style);
  root.appendChild(container);

  paneRefs = {
    host,
    root,
    container,
    title,
    textarea,
    saveButton,
    cancelButton
  };

  textarea.addEventListener("compositionstart", () => {
    isComposing = true;
  });

  textarea.addEventListener("compositionend", () => {
    isComposing = false;
  });

  textarea.addEventListener("input", () => {
    isPaneDirty = true;
  });

  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      if (event.isComposing || isComposing) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void commitPane();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePane();
    }
  });

  saveButton.addEventListener("click", () => void commitPane());
  cancelButton.addEventListener("click", () => closePane());

  return paneRefs;
}

function isEventFromPane(event: Event, refs: PaneRefs): boolean {
  const path = event.composedPath?.() ?? [];
  return path.includes(refs.host);
}

function isHostEnabled(config: EditorConfig): boolean {
  if (config.enabledHosts.length === 0) {
    return true;
  }
  return config.enabledHosts.some(
    (host) =>
      location.host === host || location.host.endsWith(`.${host.trim()}`)
  );
}

function isInGrid(cell: HTMLElement, config: EditorConfig): boolean {
  if (config.gridRootSelectors.length === 0) {
    return true;
  }
  return config.gridRootSelectors.some((selector) =>
    Boolean(cell.closest(selector))
  );
}

function findCellElement(
  target: HTMLElement,
  selectors: string[]
): { cell: HTMLElement; selector: string } | null {
  for (const selector of selectors) {
    const match = target.closest<HTMLElement>(selector);
    if (match) {
      return { cell: match, selector };
    }
  }
  return null;
}

function getCellValue(cell: HTMLElement): string {
  const input = cell.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea"
  );
  if (input) {
    return input.value;
  }

  if (cell.isContentEditable) {
    return cell.innerText ?? cell.textContent ?? "";
  }

  return cell.innerText ?? cell.textContent ?? "";
}

function getCellLabel(cell: HTMLElement): string | null {
  const row = cell.getAttribute("aria-rowindex");
  const col = cell.getAttribute("aria-colindex");
  if (row && col) {
    return `R${row}C${col}`;
  }

  const dataCell = cell.getAttribute("data-cell");
  if (dataCell) {
    return dataCell;
  }

  return null;
}

function dispatchInputEvents(target: HTMLElement): void {
  target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

function setCellValue(cell: HTMLElement, value: string): void {
  const input = cell.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea"
  );
  if (input) {
    input.value = value;
    dispatchInputEvents(input);
    return;
  }

  if (cell.isContentEditable) {
    cell.textContent = value;
    dispatchInputEvents(cell);
    return;
  }

  cell.textContent = value;
  dispatchInputEvents(cell);
}

function openPane(
  cell: HTMLElement,
  value: string,
  options?: OpenPaneOptions
): void {
  const refs = ensurePane();
  activeCell = cell;
  paneSessionId += 1;
  isPaneDirty = false;
  const label = getCellLabel(cell);
  refs.title.textContent = label ? `Cell Editor (${label})` : "Cell Editor";
  refs.textarea.value = value;
  refs.container.dataset.open = "true";
  refs.textarea.focus();
  refs.textarea.setSelectionRange(value.length, value.length);
  if (options?.config?.debug) {
    logDebug(options.config, "Pane opened", {
      valueLength: value.length,
      valuePreview: value.slice(0, 80)
    });
  }

  if (options?.syncSheetsValue) {
    const config = options.config ?? lastConfig ?? DEFAULT_CONFIG;
    const sessionId = paneSessionId;
    const trySync = (delay: number) => {
      setTimeout(() => {
        if (sessionId !== paneSessionId || isPaneDirty) {
          return;
        }
        const latest = getSheetsValue(config);
        if (latest === null) {
          return;
        }
        if (refs.textarea.value !== latest) {
          logDebug(config, "Sheets value synced", { latest });
          refs.textarea.value = latest;
        }
      }, delay);
    };
    trySync(0);
    trySync(60);
    trySync(160);
    trySync(320);
    trySync(500);
    trySync(800);
  }
}

function closePane(): void {
  if (!paneRefs) {
    return;
  }
  const cellToFocus = activeCell;
  const previousCellKind = activeCellKind;
  activeCell = null;
  activeCellKind = "cell";
  isPaneDirty = false;
  paneRefs.container.dataset.open = "false";
  if (previousCellKind === "sheets") {
    scheduleSheetsFocusRestore(lastConfig ?? DEFAULT_CONFIG);
    return;
  }
  if (cellToFocus && typeof cellToFocus.focus === "function") {
    cellToFocus.focus();
  }
}

async function commitPane(): Promise<void> {
  if (!paneRefs || !activeCell) {
    return;
  }
  const value = paneRefs.textarea.value;
  if (activeCellKind === "sheets") {
    const config = lastConfig ?? DEFAULT_CONFIG;
    const applied = await setSheetsValue(value, config);
    if (!applied) {
      logDebug(config, "Sheets value apply failed");
      return;
    }
  } else {
    setCellValue(activeCell, value);
  }
  closePane();
}

function handleDocumentClick(event: MouseEvent): void {
  if (event.button !== 0) {
    return;
  }
  if (suppressNextPointer) {
    suppressNextPointer = false;
    return;
  }

  const config = loadConfig();
  logDebug(config, "Pointer event captured", {
    type: event.type,
    target: event.target
  });
  if (!isHostEnabled(config)) {
    logDebug(config, "Host is not enabled", location.host);
    return;
  }
  lastConfig = config;

  const refs = ensurePane();
  if (isEventFromPane(event, refs)) {
    return;
  }

  const target = event.target as HTMLElement | null;
  if (!target) {
    return;
  }
  lastPointerPosition = { x: event.clientX, y: event.clientY };

  const match = findCellElement(target, config.cellSelectors);
  if (match) {
    if (!isInGrid(match.cell, config)) {
      logDebug(config, "Cell is outside grid", match.cell);
      return;
    }
    activeCellKind = "cell";
    logDebug(config, "Cell matched", {
      selector: match.selector,
      cell: match.cell
    });
    const value = getCellValue(match.cell);
    openPane(match.cell, value, { config });
    return;
  }

  if (isGoogleSheets()) {
    const gridTarget = findSheetsGridTarget(target);
    if (!gridTarget) {
      logDebug(config, "Sheets grid not matched", target);
      return;
    }
    activeCellKind = "sheets";
    lastSheetsGridTarget = gridTarget;
    setTimeout(() => {
      const value = getSheetsValue(config) ?? "";
      logDebug(config, "Sheets grid matched", { grid: gridTarget, value });
      openPane(gridTarget, value, { syncSheetsValue: true, config });
    }, 0);
    return;
  }

  logDebug(config, "No cell match", target);
}

function openSheetsPane(config: EditorConfig): void {
  const gridContainer = document.querySelector<HTMLElement>(
    SHEETS_GRID_SELECTORS.join(", ")
  );
  if (!gridContainer) {
    return;
  }
  activeCellKind = "sheets";
  setTimeout(() => {
    const value = getSheetsValue(config) ?? "";
    logDebug(config, "Sheets pane opened via keyboard", { value });
    openPane(gridContainer, value, { syncSheetsValue: true, config });
  }, 0);
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (!isGoogleSheets()) {
    return;
  }

  const config = loadConfig();
  if (!isHostEnabled(config)) {
    return;
  }
  lastConfig = config;

  const refs = ensurePane();
  if (isEventFromPane(event, refs)) {
    return;
  }

  const isPaneOpen = paneRefs?.container.dataset.open === "true";
  if (isPaneOpen) {
    const target = event.target as HTMLElement | null;
    const isEditing = isSheetsEditableTarget(target);
    if (!isEditing) {
      if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.isComposing || isComposing) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        focusPaneFromSheetsSelection(config);
        return;
      }

      if (event.key === "F2") {
        event.preventDefault();
        event.stopPropagation();
        focusPaneFromSheetsSelection(config);
        return;
      }
    }
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    scheduleSheetsFocusRestore(config);
    logDebug(config, "Escape key detected: restored grid focus");
    return;
  }

  if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
    if (event.isComposing || isComposing) {
      return;
    }
    logDebug(config, "Enter key detected on grid");
    openSheetsPane(config);
    return;
  }

  if (event.key === "F2") {
    logDebug(config, "F2 key detected on grid");
    openSheetsPane(config);
  }
}

window.addEventListener("pointerdown", handleDocumentClick, true);
window.addEventListener("keydown", handleDocumentKeydown, true);
