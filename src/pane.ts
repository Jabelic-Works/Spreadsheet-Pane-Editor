import { scheduleBoundedRetries } from "./sync";

type PaneRefs = {
  host: HTMLDivElement;
  root: ShadowRoot;
  container: HTMLDivElement;
  title: HTMLDivElement;
  textarea: HTMLTextAreaElement;
  saveButton: HTMLButtonElement;
  cancelButton: HTMLButtonElement;
};

export type PaneOpenOptions = {
  label?: string | null;
  value: string;
  onCommit: (value: string) => void | Promise<void>;
  onCancel: () => void;
  getLatestValue?: () => string | null;
  syncRetryDelaysMs?: readonly number[];
};

export type PaneController = {
  open: (options: PaneOpenOptions) => void;
  close: () => void;
  focus: (nextValue?: string | null) => void;
  containsEvent: (event: Event) => boolean;
  hasTextFocus: () => boolean;
  handleKeydown: (event: KeyboardEvent) => boolean;
  handlePaste: (event: ClipboardEvent) => boolean;
  isOpen: () => boolean;
  isDirty: () => boolean;
  getValue: () => string;
};

const PANE_HOST_ID = "sp-editor-pane-host";
const PANE_CONTAINER_ID = "sp-editor-pane";
const PANE_TITLE = "Cell Editor";

export function createPaneController(): PaneController {
  let paneRefs: PaneRefs | null = null;
  let isComposing = false;
  let isDirty = false;
  let isCommitting = false;
  let currentSessionId = 0;
  let cancelSync = () => {};
  let onCommit: PaneOpenOptions["onCommit"] = () => {};
  let onCancel: PaneOpenOptions["onCancel"] = () => {};

  function cancelSyncWork(): void {
    cancelSync();
    cancelSync = () => {};
  }

  function focusTextarea(textarea: HTMLTextAreaElement): void {
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function isPaneVisible(): boolean {
    return paneRefs?.container.dataset.open === "true";
  }

  function hasTextFocus(): boolean {
    if (!paneRefs || !isPaneVisible()) {
      return false;
    }

    return (
      paneRefs.root.activeElement === paneRefs.textarea ||
      paneRefs.textarea.matches(":focus") ||
      document.activeElement === paneRefs.host
    );
  }

  function isLocalEditShortcut(event: KeyboardEvent): boolean {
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

  function isPaneKeyboardEvent(event: KeyboardEvent): boolean {
    if (!paneRefs || !isPaneVisible()) {
      return false;
    }

    const path = event.composedPath?.() ?? [];
    return path.includes(paneRefs.host) || hasTextFocus();
  }

  function runPaneKeyboardCommand(event: KeyboardEvent): boolean {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      if (event.isComposing || isComposing) {
        return true;
      }
      event.preventDefault();
      void requestCommit();
      return true;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return true;
    }

    return false;
  }

  function startExternalSync(
    sessionId: number,
    getLatestValue: () => string | null,
    retryDelaysMs: readonly number[]
  ): void {
    const syncLatest = () => {
      if (sessionId !== currentSessionId || isDirty || !isPaneVisible() || !paneRefs) {
        return;
      }
      const latest = getLatestValue();
      if (latest === null || paneRefs.textarea.value === latest) {
        return;
      }
      paneRefs.textarea.value = latest;
    };

    syncLatest();
    cancelSync = scheduleBoundedRetries(retryDelaysMs, syncLatest);
  }

  async function requestCommit(): Promise<void> {
    if (!paneRefs || isCommitting) {
      return;
    }
    isCommitting = true;
    try {
      await onCommit(paneRefs.textarea.value);
    } finally {
      isCommitting = false;
    }
  }

  function applyPastedText(text: string): boolean {
    if (!paneRefs) {
      return false;
    }

    const textarea = paneRefs.textarea;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;

    textarea.setRangeText(text, start, end, "end");
    textarea.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertFromPaste",
        data: text
      })
    );

    return true;
  }

  function handlePaste(event: ClipboardEvent): boolean {
    if (!paneRefs || !isPaneVisible()) {
      return false;
    }

    const path = event.composedPath?.() ?? [];
    const shouldHandle = path.includes(paneRefs.host) || hasTextFocus();
    if (!shouldHandle) {
      return false;
    }

    const pastedText = event.clipboardData?.getData("text/plain");
    if (pastedText == null) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    return applyPastedText(pastedText);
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
    title.textContent = PANE_TITLE;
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
      isDirty = true;
      cancelSyncWork();
    });

    textarea.addEventListener("keydown", (event) => {
      if (isLocalEditShortcut(event) || runPaneKeyboardCommand(event)) {
        event.stopPropagation();
        return;
      }
    });

    textarea.addEventListener("copy", (event) => {
      event.stopPropagation();
    });
    textarea.addEventListener("cut", (event) => {
      event.stopPropagation();
    });
    textarea.addEventListener("paste", (event) => {
      if (handlePaste(event)) {
        return;
      }
      event.stopPropagation();
    });
    textarea.addEventListener("contextmenu", (event) => {
      event.stopPropagation();
    });

    saveButton.addEventListener("click", () => {
      void requestCommit();
    });
    cancelButton.addEventListener("click", () => {
      onCancel();
    });

    return paneRefs;
  }

  return {
    open(options) {
      const refs = ensurePane();
      currentSessionId += 1;
      isDirty = false;
      onCommit = options.onCommit;
      onCancel = options.onCancel;
      cancelSyncWork();

      refs.title.textContent = options.label
        ? `${PANE_TITLE} (${options.label})`
        : PANE_TITLE;
      refs.textarea.value = options.value;
      refs.container.dataset.open = "true";
      focusTextarea(refs.textarea);

      if (options.getLatestValue) {
        startExternalSync(
          currentSessionId,
          options.getLatestValue,
          options.syncRetryDelaysMs ?? []
        );
      }
    },

    close() {
      if (!paneRefs) {
        return;
      }
      currentSessionId += 1;
      isDirty = false;
      cancelSyncWork();
      paneRefs.container.dataset.open = "false";
    },

    focus(nextValue) {
      if (!paneRefs || !isPaneVisible()) {
        return;
      }
      if (!isDirty && nextValue !== undefined && nextValue !== null) {
        paneRefs.textarea.value = nextValue;
      }
      paneRefs.container.dataset.open = "true";
      focusTextarea(paneRefs.textarea);
    },

    containsEvent(event) {
      if (!paneRefs) {
        return false;
      }
      const path = event.composedPath?.() ?? [];
      return path.includes(paneRefs.host);
    },

    hasTextFocus() {
      return hasTextFocus();
    },

    handleKeydown(event) {
      if (!isPaneKeyboardEvent(event)) {
        return false;
      }

      runPaneKeyboardCommand(event);
      event.stopPropagation();
      event.stopImmediatePropagation();
      return true;
    },

    handlePaste(event) {
      return handlePaste(event);
    },

    isOpen() {
      return isPaneVisible();
    },

    isDirty() {
      return isDirty;
    },

    getValue() {
      return paneRefs?.textarea.value ?? "";
    }
  };
}
