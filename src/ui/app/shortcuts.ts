import { cycleSpeed, getSpeedLabel } from '../gameSpeed.js';
import { ensureCampaignState } from '../../core/campaign.js';
import { loadFromLocalStorage, saveToLocalStorage } from '../../core/persistence.js';
import { playLoad, playSave, toggleAudio } from '../audio.js';
import { showSaveManager } from '../saveManager.js';
import { showStatistics } from '../statistics.js';
import { closeFactionChatModal, openFactionChatModal } from './factionComms.js';
import { closeTechTreeModal, toggleTechTreeModal } from './modals.js';
import { advance } from './turnFlow.js';
import { normalizeResearchForAllFactions } from './playerSetup.js';
import { toggleTheme } from './debugHooks.js';
import { app, hooks } from './appState.js';

export const createShortcutsOverlay = (): HTMLElement => {
  const overlay = document.createElement('div');
  overlay.id = 'shortcutsOverlay';
  overlay.className = 'overlay shortcuts-overlay';
  overlay.innerHTML = `
    <div class="overlay__content">
      <h2 class="overlay__title">Keyboard Shortcuts</h2>
      <div class="shortcuts-grid">
        <div class="shortcut-row"><kbd>Space</kbd> / <kbd>Enter</kbd><span>Advance turn</span></div>
        <div class="shortcut-row"><kbd>1</kbd> - <kbd>5</kbd><span>Select faction</span></div>
        <div class="shortcut-row"><kbd>Esc</kbd><span>Close overlay / Deselect</span></div>
        <div class="shortcut-row"><kbd>S</kbd><span>Quick save</span></div>
        <div class="shortcut-row"><kbd>L</kbd><span>Quick load</span></div>
        <div class="shortcut-row"><kbd>F5</kbd><span>Save manager</span></div>
        <div class="shortcut-row"><kbd>Tab</kbd><span>Statistics</span></div>
        <div class="shortcut-row"><kbd>R</kbd><span>Reset game</span></div>
        <div class="shortcut-row"><kbd>T</kbd><span>Open Tech Tree</span></div>
        <div class="shortcut-row"><kbd>C</kbd><span>Open faction comms</span></div>
        <div class="shortcut-row"><kbd>M</kbd><span>Toggle sound</span></div>
        <div class="shortcut-row"><kbd>G</kbd><span>Cycle game speed</span></div>
        <div class="shortcut-row"><kbd>B</kbd><span>Toggle light/dark theme</span></div>
        <div class="shortcut-row"><kbd>?</kbd><span>Toggle this help</span></div>
      </div>
      <button class="overlay__start" id="closeShortcuts">Close</button>
    </div>
  `;
  return overlay;
};

export const toggleShortcutsOverlay = (): void => {
  let overlay = document.getElementById('shortcutsOverlay');
  if (app.shortcutsOverlayVisible && overlay) {
    overlay.classList.add('is-hidden');
    app.shortcutsOverlayVisible = false;
  } else {
    if (!overlay) {
      overlay = createShortcutsOverlay();
      document.body.appendChild(overlay);
      const closeBtn = overlay.querySelector('#closeShortcuts');
      closeBtn?.addEventListener('click', toggleShortcutsOverlay);
    }
    overlay.classList.remove('is-hidden');
    app.shortcutsOverlayVisible = true;
  }
};

export const handleKeyboardShortcuts = (event: KeyboardEvent): void => {
  // Ignore if user is typing in an input
  const target = event.target as HTMLElement;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
    return;
  }

  const key = event.key.toLowerCase();

  // ? or / for help
  if (key === '?' || (event.shiftKey && key === '/')) {
    event.preventDefault();
    toggleShortcutsOverlay();
    return;
  }

  // Escape to close overlays
  if (key === 'escape') {
    event.preventDefault();
    if (app.factionChatModalOverlay) {
      closeFactionChatModal();
      return;
    }
    // Close tech tree modal first if open
    if (app.techTreeModalInstance?.isOpen()) {
      closeTechTreeModal();
      return;
    }
    if (app.shortcutsOverlayVisible) {
      toggleShortcutsOverlay();
      return;
    }
    // Deselect tech
    if (app.selectedTechId) {
      app.selectedTechId = null;
    }
    return;
  }

  // Don't process other shortcuts if overlays are open
  if (!app.campaignStarted || app.state.gameOver || app.shortcutsOverlayVisible) {
    return;
  }

  switch (key) {
    case ' ':
    case 'enter':
      event.preventDefault();
      if (!app.pendingEvent) {
        advance();
      }
      break;

    case '1':
    case '2':
    case '3':
    case '4':
    case '5': {
      event.preventDefault();
      const factionIds = Object.keys(app.state.factions);
      const index = parseInt(key) - 1;
      if (index < factionIds.length) {
        app.focusFactionId = factionIds[index];
        hooks.render(app.state);
      }
      break;
    }

    case 's':
      event.preventDefault();
      if (saveToLocalStorage(app.state, 'quicksave')) {
        playSave();
        app.state.log.push('Game saved to quicksave slot.');
        hooks.render(app.state);
      }
      break;

    case 'l':
      event.preventDefault();
      const loadedState = loadFromLocalStorage('quicksave');
      if (loadedState) {
        playLoad();
        app.state = loadedState;
        ensureCampaignState(app.state);
        app.pendingEvent = app.state.eventState?.pending?.[app.playerFactionId] ?? null;
        normalizeResearchForAllFactions();
        app.state.log.push('Game loaded from quicksave slot.');
        hooks.render(app.state);
      } else {
        app.state.log.push('No quicksave found.');
        hooks.render(app.state);
      }
      break;

    case 'm':
      event.preventDefault();
      const enabled = toggleAudio();
      app.state.log.push(`Sound ${enabled ? 'enabled' : 'disabled'}.`);
      hooks.render(app.state);
      break;

    case 'g':
      event.preventDefault();
      const newSpeed = cycleSpeed();
      app.state.log.push(`Game speed: ${getSpeedLabel()}`);
      hooks.render(app.state);
      break;

    case 'r':
      event.preventDefault();
      if (confirm('Reset the game? All progress will be lost.')) {
        hooks.reset();
      }
      break;

    case 't':
      event.preventDefault();
      toggleTechTreeModal();
      break;

    case 'c':
      event.preventDefault();
      openFactionChatModal();
      break;

    case 'b':
      event.preventDefault();
      toggleTheme();
      const isLight = document.body.classList.contains('theme-light');
      app.state.log.push(`Theme: ${isLight ? 'Light' : 'Dark'} mode`);
      hooks.render(app.state);
      break;
  }

  // Function keys (use event.key directly as they're like 'F5')
  if (event.key === 'F5') {
    event.preventDefault();
    showSaveManager(app.state, {
      onLoad: (loadedState) => {
        app.state = loadedState;
        ensureCampaignState(app.state);
        app.pendingEvent = app.state.eventState?.pending?.[app.playerFactionId] ?? null;
        normalizeResearchForAllFactions();
        hooks.render(app.state);
      },
      onClose: () => {},
    });
  }

  // Tab for statistics
  if (event.key === 'Tab') {
    event.preventDefault();
    showStatistics();
  }
};

export const bindGearMenu = (): void => {
  const gearMenuBtn = document.getElementById('gearMenuBtn');
  const gearMenu = document.getElementById('gearMenu');
  if (gearMenuBtn && gearMenu) {
    gearMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      gearMenu.classList.toggle('is-open');
    });
    document.addEventListener('click', () => gearMenu.classList.remove('is-open'));
    document.getElementById('gearReset')?.addEventListener('click', () => {
      gearMenu.classList.remove('is-open');
      if (confirm('Reset the game? All progress will be lost.')) {
        hooks.reset();
      }
    });
    document.getElementById('gearStats')?.addEventListener('click', () => {
      gearMenu.classList.remove('is-open');
      showStatistics();
    });
    document.getElementById('gearKeys')?.addEventListener('click', () => {
      gearMenu.classList.remove('is-open');
      toggleShortcutsOverlay();
    });
  }
};
