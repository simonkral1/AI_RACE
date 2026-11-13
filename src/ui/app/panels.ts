import { GameState } from '../../core/types.js';
import { type MapTargetAction, mountWorldMap } from '../components/WorldMapCanvas.js';
import { formatEffectPreviewText } from '../../core/effectFormatter.js';
import { getObservedFaction, getVisibleLog } from '../../core/intelligence.js';
import { renderFactionList, renderVictoryTracker } from '../components/index.js';
import { round1 } from '../../core/utils.js';
import { app, eventPanel, factionList, focusCard, headerElement, hooks, recentActions, victoryTrackerContainer, worldMapContainer } from './appState.js';
import { initEventModal } from './modals.js';
import { focusDirective } from './directives.js';
import { offerAgreementFromMap, openFactionChatModal, openTalk, unreadFor } from './factionComms.js';
import { REGION_PROFILES } from '../../data/regionProfiles.js';
import { CONTESTED_REGIONS, regionForAsset } from '../map/geography.js';
import { REGION_MARK_AT, refreshRegionMoves } from './regionLife.js';
import { MAX_TURN } from '../../core/constants.js';
import { renderResourceBar } from '../components/ResourceBar.js';
import { renderRaceStrip } from '../components/RaceStrip.js';
import { advanceSnapshot, buildRaceModel, buildResourceModel } from '../hud/adapter.js';

export const getTension = (state: GameState): string => {
  const capability = Object.values(state.factions).reduce((sum, f) => sum + f.capabilityScore, 0);
  if (capability > 140) return 'Severe';
  if (capability > 90) return 'Elevated';
  if (capability > 50) return 'Rising';
  return 'Low';
};

export const getAgiClock = (state: GameState): string => {
  const best = Math.max(...Object.values(state.factions).map((f) => f.capabilityScore));
  if (state.gameOver) return state.winnerId ? 'Resolved' : state.lossType === 'catastrophe' ? 'Catastrophe' : 'Stalemate';
  if (best > 70) return 'Late phase';
  if (best > 45) return 'Mid phase';
  if (best > 25) return 'Early phase';
  return 'Nascent';
};

export const renderFactions = (state: GameState): void => {
  if (!factionList) return;

  // Use the new FactionCard component system
  const factions = Object.values(state.factions);
  const factionListElement = renderFactionList(
    factions,
    app.playerFactionId,
    app.focusFactionId,
    (id: string) => {
      app.focusFactionId = id;
      hooks.render(state);
    }
  );

  factionList.replaceChildren(factionListElement);
};

export const bandFor = (value: number) => {
  if (value < 40) return { label: 'Low', pct: 25 };
  if (value < 70) return { label: 'Med', pct: 55 };
  return { label: 'High', pct: 85 };
};

export const canSeeExact = (factionId: string): boolean => factionId === app.playerFactionId;

export const renderLog = (state: GameState): void => {
  if (!recentActions) return;
  recentActions.innerHTML = '';
  const entries = getVisibleLog(state, app.playerFactionId).slice(-6).reverse();
  for (const entry of entries) {
    const li = document.createElement('li');
    li.textContent = entry;
    recentActions.appendChild(li);
  }
};

export const formatEffectPreview = formatEffectPreviewText;

export const renderEventPanel = (): void => {
  initEventModal();

  if (app.pendingEvent && app.eventModalInstance && !app.eventModalInstance.isOpen()) {
    app.eventModalInstance.open(app.pendingEvent);
  }

  if (!eventPanel) return;
  if (!app.pendingEvent) {
    eventPanel.innerHTML = '<div class="event-panel__empty">No active events.</div>';
    return;
  }

  const choicesHtml = app.pendingEvent.choices
    .map(
      (choice) => {
        const effectPreview = formatEffectPreview(choice.effects);
        return `
        <button class="event-panel__choice" data-event-choice="${choice.id}">
          <div class="event-panel__choice-title">${choice.label}</div>
          <div class="event-panel__choice-desc">${choice.description}</div>
          ${effectPreview ? `<div class="event-panel__choice-effects">${effectPreview}</div>` : ''}
        </button>
      `;
      },
    )
    .join('');

  eventPanel.innerHTML = `
    <div class="event-panel__title">${app.pendingEvent.title}</div>
    <div class="event-panel__desc">${app.pendingEvent.description}</div>
    <div class="event-panel__choices">${choicesHtml}</div>
  `;

  const choiceButtons = eventPanel.querySelectorAll<HTMLButtonElement>('[data-event-choice]');
  for (const button of choiceButtons) {
    button.onclick = () => {
      const choiceId = button.dataset.eventChoice;
      if (!choiceId || !app.pendingEvent) return;
      // Double-click guard: disable all choices immediately on first click
      for (const btn of choiceButtons) {
        btn.disabled = true;
        btn.style.pointerEvents = 'none';
        btn.style.opacity = '0.5';
      }
      hooks.resolveEventChoice(choiceId);
    };
  }
};

export const renderFocusCard = (state: GameState): void => {
  if (!focusCard) return;
  const faction = state.factions[app.focusFactionId];
  if (!faction) return;
  const reveal = canSeeExact(faction.id);
  const capital = reveal ? round1(faction.resources.capital) : bandFor(faction.resources.capital).label;
  const safety = getObservedFaction(state, app.playerFactionId, faction.id).safety;
  const compute = reveal ? round1(faction.resources.compute) : bandFor(faction.resources.compute).label;
  const cyber = reveal ? round1(faction.resources.cybersecurity) : bandFor(faction.resources.cybersecurity).label;
  const softPower = round1(faction.resources.trust);
  const hardPower = reveal ? round1(faction.hardPower) : bandFor(faction.hardPower).label;
  const agiReady = reveal ? (faction.canDeployAgi ? 'Ready' : 'Not Ready') : 'Unknown';

  focusCard.innerHTML = `
    <div class="focus-card__title">${faction.name}</div>
    <div class="focus-card__row"><span>Type</span><span class="focus-card__value">${faction.type.toUpperCase()}</span></div>
    <div class="focus-card__row"><span>Capital</span><span class="focus-card__value">${capital}</span></div>
    <div class="focus-card__row"><span>Safety</span><span class="focus-card__value">${safety}</span></div>
    <div class="focus-card__row"><span>Compute</span><span class="focus-card__value">${compute}</span></div>
    <div class="focus-card__row"><span>Cybersecurity</span><span class="focus-card__value">${cyber}</span></div>
    <div class="focus-card__row"><span>Soft Power</span><span class="focus-card__value">${softPower}</span></div>
    <div class="focus-card__row"><span>Hard Power</span><span class="focus-card__value">${hardPower}</span></div>
    <div class="focus-card__row"><span>AGI Readiness</span><span class="focus-card__value">${agiReady}</span></div>
  `;
};

// Render the victory tracker panel
export const renderVictoryTrackerUI = (state: GameState): void => {
  if (!victoryTrackerContainer) return;
  if (!app.campaignStarted) {
    victoryTrackerContainer.innerHTML = '';
    return;
  }

  const trackerElement = renderVictoryTracker(state, app.playerFactionId, {
    collapsed: app.victoryTrackerCollapsed,
    showDistances: true,
    onToggle: (collapsed) => {
      app.victoryTrackerCollapsed = collapsed;
      renderVictoryTrackerUI(state);
    },
  });

  victoryTrackerContainer.replaceChildren(trackerElement);
};

// Update the top bar: resource tiles, date, global safety and tension (ids are stable hooks)
export const renderHeader = (state: GameState): void => {
  if (!headerElement) return;

  const turnLabel = document.getElementById('turnLabel');
  if (turnLabel) turnLabel.textContent = `${state.year} Q${state.quarter}`;

  const turnCount = document.getElementById('turnCount');
  if (turnCount) turnCount.textContent = `Turn ${Math.min(state.turn + 1, MAX_TURN)} of ${MAX_TURN}`;

  const safetyEl = document.getElementById('globalSafety');
  if (safetyEl) {
    safetyEl.textContent = String(Math.round(state.globalSafety));
    safetyEl.dataset.level = state.globalSafety >= 60 ? 'ok' : state.globalSafety >= 40 ? 'warn' : 'danger';
  }

  const tension = getTension(state);
  const tensionEl = document.getElementById('tension');
  if (tensionEl) {
    tensionEl.textContent = tension;
    tensionEl.dataset.level = tension === 'Severe' ? 'danger' : tension === 'Elevated' ? 'warn' : 'ok';
  }

  if (state.factions[app.playerFactionId]) {
    const model = buildResourceModel(state, app.playerFactionId);
    app.hud = advanceSnapshot(app.hud, state.turn, app.playerFactionId, model.metrics);
    renderResourceBar(model, app.hud.previous);
  }
};

export const renderRaceStripPanel = (state: GameState): void => {
  if (state.factions[app.playerFactionId]) renderRaceStrip(buildRaceModel(state, app.playerFactionId));
};

// Targeted actions that only make sense against labs
export const TARGETED_LAB_ONLY = new Set(['regulate', 'subsidize', 'executive_order', 'strategic_initiative']);

export const areAllied = (a: string, b: string): boolean =>
  (app.state.alliances.get(a) ?? []).includes(b) || (app.state.alliances.get(b) ?? []).includes(a);

export const formAlliance = (a: string, b: string): void => {
  if (!app.state.alliances.has(a)) app.state.alliances.set(a, []);
  if (!app.state.alliances.has(b)) app.state.alliances.set(b, []);
  const listA = app.state.alliances.get(a)!;
  const listB = app.state.alliances.get(b)!;
  if (!listA.includes(b)) listA.push(b);
  if (!listB.includes(a)) listB.push(a);
};

export const getMapTargetActions = (targetFactionId: string): MapTargetAction[] =>
  app.state.factions[targetFactionId] ? [{ id: 'write_directive', name: 'Target in directive' }] : [];

/** Append plain-language text to the directive composer and focus it (map cards, agreement offers). */
const seedDirective = (text: string): void => {
  if (app.isAdvancing || app.state.gameOver) return;
  app.directiveDraft = app.directiveDraft.trim() ? `${app.directiveDraft}\n${text}` : text;
  hooks.renderCommandCenter();
  focusDirective();
};

/** Per region on the map: last quarter's move (only when it is large enough to mark) and unread messages. */
export const regionFlags = (): NonNullable<Parameters<typeof mountWorldMap>[1]['regionFlags']> => {
  const moves = refreshRegionMoves(app.state);
  const flags: NonNullable<Parameters<typeof mountWorldMap>[1]['regionFlags']> = {};
  for (const profile of REGION_PROFILES) {
    const id = regionForAsset({ id: profile.assetId });
    if (!id || !CONTESTED_REGIONS.some((r) => r.id === id)) continue;
    const move = moves[profile.assetId] ?? 0;
    flags[id] = { move: Math.abs(move) >= REGION_MARK_AT ? move : 0, unread: unreadFor(profile.contactId) };
  }
  return flags;
};

export const renderWorldMapPanel = (): void => {
  if (!worldMapContainer) return;
  mountWorldMap(
    worldMapContainer,
    {
      state: app.state,
      playerFactionId: app.playerFactionId,
      selectedFactionId: app.selectedMapFactionId,
      negotiations: app.latestNegotiations,
      targetActions: app.selectedMapFactionId ? getMapTargetActions(app.selectedMapFactionId) : [],
      campaignStarted: app.campaignStarted,
      regionFlags: regionFlags(),
    },
    {
      onSelectFaction: (factionId) => {
        app.selectedMapFactionId = factionId;
        renderWorldMapPanel();
      },
      onTargetAction: (_actionId, targetFactionId) => {
        if (app.isAdvancing || app.state.gameOver) return;
        const targetName = app.state.factions[targetFactionId]?.name ?? targetFactionId;
        app.directiveDraft = app.directiveDraft.trim() ? `${app.directiveDraft}\nRegarding ${targetName}: ` : `Regarding ${targetName}: `;
        hooks.renderCommandCenter();
        focusDirective();
      },
      // A later package replaces the modal with a Talk tab; only this callback changes then.
      onOpenChat: (factionId) => {
        app.selectedChatFactionId = factionId;
        openFactionChatModal();
      },
      // An offer from the inspector opens the faction's thread in Talk as a pending card; their agent answers it.
      onOfferAgreement: offerAgreementFromMap,
      onSeedDirective: seedDirective,
      // A region card's Talk button opens that representative's thread.
      onTalkToRegion: (contactId) => openTalk(contactId),
    },
  );
};
