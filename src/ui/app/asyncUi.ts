import { ANALYST_TIMEOUT_MS, app } from './appState.js';

export const withRequestTimeout = <T>(promise: Promise<T>, timeoutMs = ANALYST_TIMEOUT_MS): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });

export const ensureTurnAdvanceLoadingOverlay = (): void => {
  if (app.turnAdvanceLoadingOverlay && app.turnAdvanceLoadingDetail) return;
  const overlay = document.createElement('div');
  overlay.className = 'turn-loading-overlay';
  overlay.innerHTML = `
    <div class="turn-loading-card" role="status" aria-live="polite">
      <div class="turn-loading-spinner" aria-hidden="true"></div>
      <div class="turn-loading-title">Turn in progress</div>
      <div class="turn-loading-detail">Preparing simulation update.</div>
    </div>
  `;
  document.body.appendChild(overlay);
  app.turnAdvanceLoadingOverlay = overlay;
  app.turnAdvanceLoadingDetail = overlay.querySelector('.turn-loading-detail');
};

export const setTurnAdvanceLoading = (visible: boolean, detail = 'Preparing simulation update.'): void => {
  ensureTurnAdvanceLoadingOverlay();
  if (app.turnAdvanceLoadingDetail) {
    app.turnAdvanceLoadingDetail.textContent = detail;
  }
  if (app.turnAdvanceLoadingOverlay) {
    if (visible) {
      if (app.turnAdvanceLoadingHideTimer) {
        clearTimeout(app.turnAdvanceLoadingHideTimer);
        app.turnAdvanceLoadingHideTimer = null;
      }
      if (!app.turnAdvanceLoadingOverlay.classList.contains('is-visible')) {
        app.turnAdvanceLoadingShownAt = Date.now();
      }
      app.turnAdvanceLoadingOverlay.classList.add('is-visible');
      return;
    }

    const minVisibleMs = 320;
    const elapsed = Date.now() - app.turnAdvanceLoadingShownAt;
    const delayMs = Math.max(0, minVisibleMs - elapsed);
    if (app.turnAdvanceLoadingHideTimer) {
      clearTimeout(app.turnAdvanceLoadingHideTimer);
    }
    app.turnAdvanceLoadingHideTimer = setTimeout(() => {
      app.turnAdvanceLoadingOverlay?.classList.remove('is-visible');
      app.turnAdvanceLoadingHideTimer = null;
    }, delayMs);
  }
};
