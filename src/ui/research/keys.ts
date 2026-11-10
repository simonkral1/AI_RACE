/**
 * Keyboard layers for the research screens. One capture listener on the document routes keys to the top
 * layer (confirmation above board, prompt above the page) and keeps Escape, Enter, Space and the arrow keys
 * from reaching the game's global shortcuts while a layer is open. Other keys pass through untouched.
 */

export interface KeyLayer {
  onKey: (event: KeyboardEvent) => void;
}

const stack: KeyLayer[] = [];
let installed = false;

const HANDLED = new Set(['Escape', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const route = (event: KeyboardEvent): void => {
  const top = stack[stack.length - 1];
  if (!top || !HANDLED.has(event.key)) return;
  event.stopPropagation();
  top.onKey(event);
};

export function pushKeyLayer(layer: KeyLayer): () => void {
  if (!installed) {
    document.addEventListener('keydown', route, true);
    installed = true;
  }
  stack.push(layer);
  return () => {
    const i = stack.indexOf(layer);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Move focus between the focusable items of a list with the arrow keys. Returns true when it moved. */
export function moveFocus(event: KeyboardEvent, items: HTMLElement[]): boolean {
  if (!items.length) return false;
  const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
  const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
  if (!forward && !backward) return false;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next = current < 0 ? 0 : (current + (forward ? 1 : -1) + items.length) % items.length;
  items[next].focus();
  return true;
}
