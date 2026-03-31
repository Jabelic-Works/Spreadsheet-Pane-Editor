import { isSupportedSheetsPage } from "./config";
import { createPaneController } from "./pane";
import { createSheetsController } from "./sheets";

export function bootstrap(): void {
  if (!isSupportedSheetsPage()) {
    return;
  }

  const pane = createPaneController();
  const sheets = createSheetsController(pane);

  window.addEventListener("pointerdown", sheets.handlePointerDown, true);
  window.addEventListener("keydown", sheets.handleKeydown, true);
  window.addEventListener("copy", sheets.handleClipboard, true);
  window.addEventListener("cut", sheets.handleClipboard, true);
  window.addEventListener("paste", sheets.handleClipboard, true);
  window.addEventListener("contextmenu", sheets.handleContextMenu, true);
  window.addEventListener("focusin", sheets.handleFocusIn, true);
}
