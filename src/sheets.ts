import {
  ACTIVE_CELL_SELECTORS,
  DOM_CACHE_TTL_MS,
  FOCUS_RETRY_DELAYS_MS,
  GRID_FOCUS_SELECTORS,
  PANE_SYNC_RETRY_DELAYS_MS,
  SET_VALUE_RETRY_DELAYS_MS,
  SHEETS_FORMULA_SELECTORS,
  SHEETS_GRID_SELECTORS,
  SHEETS_HEADER_SELECTORS
} from "./config";
import type { PaneController } from "./pane";
import { retryWithDelays, scheduleBoundedRetries, wait } from "./sync";

type Point = { x: number; y: number };
type SheetsEditable = HTMLElement | HTMLInputElement | HTMLTextAreaElement;

export type SheetsController = {
  handlePointerDown: (event: MouseEvent) => void;
  handleKeydown: (event: KeyboardEvent) => void;
  handleClipboard: (event: Event) => void;
  handleContextMenu: (event: MouseEvent) => void;
  handleFocusIn: () => void;
};

export function createSheetsController(pane: PaneController): SheetsController {
  let suppressNextPointer = false;
  let lastPointerPosition: Point | null = null;
  let lastGridTarget: HTMLElement | null = null;

  let cachedGridFocusTarget: HTMLElement | null = null;
  let cachedGridFocusResolvedAt = 0;
  let cachedEditableCandidates: SheetsEditable[] = [];
  let cachedEditableResolvedAt = 0;
  let cachedPreferredEditable: SheetsEditable | null = null;
  let cachedPreferredResolvedAt = 0;
  let cancelFocusRestore = () => {};

  function isCacheFresh(resolvedAt: number): boolean {
    return Date.now() - resolvedAt < DOM_CACHE_TTL_MS;
  }

  function invalidateDomCache(): void {
    cachedGridFocusTarget = null;
    cachedGridFocusResolvedAt = 0;
    cachedEditableCandidates = [];
    cachedEditableResolvedAt = 0;
    cachedPreferredEditable = null;
    cachedPreferredResolvedAt = 0;
  }

  function cancelFocusRestoreWork(): void {
    cancelFocusRestore();
    cancelFocusRestore = () => {};
  }

  function findClosestBySelectors(
    target: HTMLElement,
    selectors: readonly string[]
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

  function resolveEditableElement(element: HTMLElement): SheetsEditable | null {
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      return element;
    }
    if (element.isContentEditable || element.getAttribute("role") === "textbox") {
      return element;
    }
    return (
      element.querySelector<HTMLElement>(
        "input, textarea, [contenteditable=\"true\"], [role=\"textbox\"]"
      ) ?? null
    );
  }

  function queryEditableCandidates(): SheetsEditable[] {
    const seen = new Set<HTMLElement>();
    const candidates: SheetsEditable[] = [];

    for (const selector of SHEETS_FORMULA_SELECTORS) {
      const matches = Array.from(document.querySelectorAll<HTMLElement>(selector));
      for (const match of matches) {
        if (seen.has(match)) {
          continue;
        }
        seen.add(match);
        const resolved = resolveEditableElement(match);
        if (resolved && !candidates.includes(resolved)) {
          candidates.push(resolved);
        }
      }
    }

    return candidates;
  }

  function getSheetsEditableCandidates(): SheetsEditable[] {
    if (isCacheFresh(cachedEditableResolvedAt) && cachedEditableCandidates.length > 0) {
      const connected = cachedEditableCandidates.filter((candidate) =>
        candidate.isConnected
      );
      if (connected.length > 0) {
        cachedEditableCandidates = connected;
        return connected;
      }
    }

    cachedEditableCandidates = queryEditableCandidates();
    cachedEditableResolvedAt = Date.now();
    return cachedEditableCandidates;
  }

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
      (left, right) => scoreSheetsCandidate(right) - scoreSheetsCandidate(left)
    );

    return sorted[0] ?? null;
  }

  function getPreferredEditable(): SheetsEditable | null {
    if (
      isCacheFresh(cachedPreferredResolvedAt) &&
      cachedPreferredEditable &&
      cachedPreferredEditable.isConnected
    ) {
      return cachedPreferredEditable;
    }

    cachedPreferredEditable = selectBestSheetsCandidate(getSheetsEditableCandidates());
    cachedPreferredResolvedAt = Date.now();
    return cachedPreferredEditable;
  }

  function normalizeSheetsText(value: string): string {
    return value.replace(/\r\n/g, "\n").replace(/\n$/, "");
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

  function applyValueToEditable(input: SheetsEditable, value: string): boolean {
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
      return true;
    }

    if (!input.isContentEditable) {
      return false;
    }

    input.focus();
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(input);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    document.execCommand?.("selectAll");

    const normalized = value.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");

    if (lines.length === 1) {
      const inserted = Boolean(document.execCommand?.("insertText", false, normalized));
      if (!inserted) {
        input.innerText = normalized;
      }
      fireInputEvents(
        input,
        normalized,
        inserted ? "insertText" : "insertFromPaste"
      );
    } else {
      let insertOk = true;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        insertOk =
          Boolean(document.execCommand?.("insertText", false, line)) && insertOk;
        if (index < lines.length - 1) {
          const lineBreakOk = Boolean(document.execCommand?.("insertLineBreak"));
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
    }

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    input.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", bubbles: true })
    );
    input.blur();
    return true;
  }

  function getSheetsValue(): string | null {
    const input = getPreferredEditable();
    if (!input) {
      return null;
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

  async function setSheetsValue(value: string): Promise<boolean> {
    return retryWithDelays(SET_VALUE_RETRY_DELAYS_MS, async () => {
      const current = getSheetsValue();
      if (current === value) {
        return true;
      }

      const target = getPreferredEditable();
      if (!target) {
        return false;
      }

      applyValueToEditable(target, value);
      invalidateDomCache();
      await wait(60);
      return getSheetsValue() === value;
    });
  }

  function getGridFocusTarget(): HTMLElement | null {
    if (
      isCacheFresh(cachedGridFocusResolvedAt) &&
      cachedGridFocusTarget &&
      cachedGridFocusTarget.isConnected
    ) {
      return cachedGridFocusTarget;
    }

    for (const selector of GRID_FOCUS_SELECTORS) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element) {
        cachedGridFocusTarget = element;
        cachedGridFocusResolvedAt = Date.now();
        return element;
      }
    }

    cachedGridFocusTarget = null;
    cachedGridFocusResolvedAt = Date.now();
    return null;
  }

  function findGridTargetFromPointer(target: HTMLElement): HTMLElement | null {
    if (findClosestBySelectors(target, SHEETS_HEADER_SELECTORS)) {
      return null;
    }

    return findClosestBySelectors(target, SHEETS_GRID_SELECTORS);
  }

  function isSheetsEditableTarget(target: HTMLElement | null): boolean {
    if (!target) {
      return false;
    }

    return Boolean(findClosestBySelectors(target, SHEETS_FORMULA_SELECTORS));
  }

  function focusSheetsGrid(): boolean {
    const gridTarget = lastGridTarget?.isConnected ? lastGridTarget : getGridFocusTarget();
    if (!gridTarget) {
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

    return true;
  }

  function blurSheetsEditors(): void {
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === "function") {
      active.blur();
    }

    for (const candidate of getSheetsEditableCandidates()) {
      if (candidate instanceof HTMLElement && typeof candidate.blur === "function") {
        candidate.blur();
      }
    }
  }

  function clampValue(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
  }

  function findActiveSheetsCellRect(): DOMRect | null {
    const scopeSelector = SHEETS_GRID_SELECTORS.join(", ");

    for (const selector of ACTIVE_CELL_SELECTORS) {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element || !element.closest(scopeSelector)) {
        continue;
      }

      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return rect;
      }
    }

    return null;
  }

  function dispatchGridActivation(): void {
    const gridTarget = lastGridTarget?.isConnected ? lastGridTarget : getGridFocusTarget();
    if (!gridTarget) {
      return;
    }

    const rect = gridTarget.getBoundingClientRect();
    const baseX = lastPointerPosition?.x ?? rect.left + Math.min(rect.width / 2, 8);
    const baseY = lastPointerPosition?.y ?? rect.top + Math.min(rect.height / 2, 8);
    const anchorRect = findActiveSheetsCellRect();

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
    const eventInit = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0
    };
    gridTarget.dispatchEvent(new MouseEvent("mousedown", eventInit));
    gridTarget.dispatchEvent(new MouseEvent("mouseup", eventInit));
    gridTarget.dispatchEvent(new MouseEvent("click", eventInit));
  }

  function restoreNavigationFocus(): void {
    invalidateDomCache();
    blurSheetsEditors();
    focusSheetsGrid();
    dispatchGridActivation();
  }

  function scheduleFocusRestore(): void {
    cancelFocusRestoreWork();
    restoreNavigationFocus();
    cancelFocusRestore = scheduleBoundedRetries(
      FOCUS_RETRY_DELAYS_MS,
      restoreNavigationFocus
    );
  }

  function openPaneForGridTarget(gridTarget: HTMLElement): void {
    lastGridTarget = gridTarget;

    window.setTimeout(() => {
      if (!gridTarget.isConnected) {
        return;
      }

      pane.open({
        value: getSheetsValue() ?? "",
        onCommit: async (nextValue) => {
          const applied = await setSheetsValue(nextValue);
          if (!applied) {
            return;
          }
          pane.close();
          scheduleFocusRestore();
        },
        onCancel: () => {
          pane.close();
          scheduleFocusRestore();
        },
        getLatestValue: getSheetsValue,
        syncRetryDelaysMs: PANE_SYNC_RETRY_DELAYS_MS
      });
    }, 0);
  }

  function focusPaneFromSelection(): void {
    pane.focus(pane.isDirty() ? undefined : getSheetsValue());
  }

  function openPaneFromKeyboard(): void {
    const gridTarget = getGridFocusTarget();
    if (!gridTarget) {
      return;
    }

    openPaneForGridTarget(gridTarget);
  }

  function isPaneEditingShortcut(event: KeyboardEvent): boolean {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) {
      return false;
    }

    const key = event.key.toLowerCase();
    return (
      key === "a" ||
      key === "c" ||
      key === "v" ||
      key === "x" ||
      key === "y" ||
      key === "z"
    );
  }

  return {
    handlePointerDown(event) {
      if (event.button !== 0) {
        return;
      }

      invalidateDomCache();

      if (suppressNextPointer) {
        suppressNextPointer = false;
        return;
      }

      if (pane.containsEvent(event)) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (!target) {
        return;
      }

      lastPointerPosition = { x: event.clientX, y: event.clientY };

      const gridTarget = findGridTargetFromPointer(target);
      if (!gridTarget) {
        return;
      }

      openPaneForGridTarget(gridTarget);
    },

    handleKeydown(event) {
      if (pane.containsEvent(event) || pane.hasTextFocus()) {
        // Keep native textarea shortcuts inside the pane instead of leaking to Sheets.
        if (isPaneEditingShortcut(event)) {
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
        return;
      }

      if (pane.isOpen()) {
        const target = event.target as HTMLElement | null;
        if (!isSheetsEditableTarget(target)) {
          if (
            event.key === "Enter" &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            if (event.isComposing) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            focusPaneFromSelection();
            return;
          }

          if (event.key === "F2") {
            event.preventDefault();
            event.stopPropagation();
            focusPaneFromSelection();
          }
        }
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        scheduleFocusRestore();
        return;
      }

      if (
        event.key === "Enter" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (event.isComposing) {
          return;
        }
        openPaneFromKeyboard();
        return;
      }

      if (event.key === "F2") {
        openPaneFromKeyboard();
      }
    },

    handleClipboard(event) {
      const clipboardEvent = event as ClipboardEvent;
      if (clipboardEvent.type === "paste" && pane.handlePaste(clipboardEvent)) {
        return;
      }

      if (!pane.containsEvent(event) && !pane.hasTextFocus()) {
        return;
      }

      event.stopPropagation();
      event.stopImmediatePropagation();
    },

    handleContextMenu(event) {
      if (!pane.containsEvent(event) && !pane.hasTextFocus()) {
        return;
      }

      event.stopPropagation();
      event.stopImmediatePropagation();
    },

    handleFocusIn() {
      invalidateDomCache();
    }
  };
}
