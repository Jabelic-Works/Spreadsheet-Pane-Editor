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
  window.addEventListener("focusin", sheets.handleFocusIn, true);
}
