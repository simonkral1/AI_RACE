import { ensureCampaignState } from '../../core/campaign.js';
import { getObservedFaction } from '../../core/intelligence.js';
import { getResearchPool } from '../../core/research.js';
import { getEconomyForecast, getResearchForecast } from '../../core/forecast.js';
import { round1 } from '../../core/utils.js';
import { readPlayerOrders } from './directives.js';
import { composePlayerIntent } from '../../ai/rulingFlow.js';
import { lastRulingRecord } from '../rail/briefModel.js';
import { situationsVisibleTo } from '../../core/adjudication/index.js';
import { situationView } from '../../ai/rulingPrompts.js';
import { ADVISOR_ID, rail } from '../rail/railState.js';
import { getChatHistoryForFaction, unreadFor } from './factionComms.js';
import { REGION_PROFILES } from '../../data/regionProfiles.js';
import { describeLean, contestedAssets } from '../../core/regions.js';
import { refreshRegionMoves } from './regionLife.js';
import { getAdvisorThread } from './gamemasterPanel.js';
import { app, hooks } from './appState.js';

// Theme initialization - default to dark shell (cinematic command-center)
// .theme-light = light shell brightness; no class = dark (default)
export const initTheme = (): void => {
  const savedTheme = localStorage.getItem('agi-race-theme');
  // Default to dark shell unless user previously chose light
  const theme = savedTheme ?? 'dark';
  document.body.classList.toggle('theme-light', theme === 'light');
};

export const toggleTheme = (): void => {
  const isLight = document.body.classList.toggle('theme-light');
  localStorage.setItem('agi-race-theme', isLight ? 'light' : 'dark');
};

declare global {
  interface Window {
    toggleTheme?: () => void;
  }
}

export const renderGameToText = (): string => {
  const outcome = app.state.gameOver
    ? (app.state.winnerId ? `winner:${app.state.winnerId}` : app.state.lossType === 'catastrophe' ? 'catastrophe' : 'stalemate')
    : 'in_progress';
  const playerFaction = app.state.factions[app.playerFactionId];
  const payload = {
    mode: app.campaignStarted ? (app.state.gameOver ? 'ended' : 'running') : 'setup',
    year: app.state.year,
    quarter: app.state.quarter,
    turn: app.state.turn,
    gameOver: app.state.gameOver,
    winnerId: app.state.winnerId ?? null,
    outcome,
    playerFactionId: app.playerFactionId,
    playerCanDeployAgi: playerFaction?.canDeployAgi ?? false,
    focusFactionId: app.focusFactionId,
    campaign: {
      player: ensureCampaignState(app.state).factions[app.playerFactionId],
      agreements: ensureCampaignState(app.state).agreements.filter(a => a.proposerId === app.playerFactionId || a.targetId === app.playerFactionId),
      assets: ensureCampaignState(app.state).assets,
      // The capability track, kept under the old names so existing readers keep working.
      researchTarget: playerFaction?.researchTargets?.capability ?? playerFaction?.researchTarget ?? null,
      researchPool: playerFaction ? getResearchPool(playerFaction, 'capability') : 0,
    },
    posture: playerFaction ? { ...playerFaction.posture } : null,
    postureBase: playerFaction ? { ...playerFaction.postureBase } : null,
    researchPools: playerFaction ? { ...playerFaction.researchPools } : null,
    researchTargets: playerFaction ? { capability: playerFaction.researchTargets?.capability ?? null, safety: playerFaction.researchTargets?.safety ?? null } : null,
    forecast: playerFaction ? { research: getResearchForecast(app.state, app.playerFactionId), economy: getEconomyForecast(app.state, app.playerFactionId) } : null,
    activeBranch: app.activeBranch,
    selectedTechId: app.selectedTechId,
    globalSafety: round1(app.state.globalSafety),
    intent: composePlayerIntent([...app.lockedDirectives, app.directiveDraft]) || null,
    lastRuling: (() => {
      const record = lastRulingRecord(app.state)?.records.find((r) => r.factionId === app.playerFactionId);
      return record ? { intent: record.intent, summary: record.intentSummary, verdict: record.verdict, narrative: record.narrative, checks: record.checks, applied: record.applied, clamped: record.clamped } : null;
    })(),
    situations: situationsVisibleTo(app.state, app.playerFactionId).map((s) => ({ ...situationView(app.state, s), endsTurn: s.endsTurn ?? null })),
    narrativeDirective: app.narrativeDirective || null,
    lockedDirectives: [...app.lockedDirectives],
    directiveDraft: app.directiveDraft || null,
    directiveInterpretation: {
      note: app.directiveInterpretationNote,
      source: app.directiveInterpretationSource,
      pending: app.directiveInterpretationPending,
    },
    playerActionResults: app.state.actionResults?.filter(r => r.factionId === app.playerFactionId) ?? [],
    playerOrders: readPlayerOrders().map((order) => ({
      actionId: order.actionId,
      openness: order.openness,
      targetFactionId: order.targetFactionId ?? null,
    })),
    pendingEvent: app.pendingEvent ? { id: app.pendingEvent.id, title: app.pendingEvent.title } : null,
    actionReview: {
      pendingCount: app.pendingActionReviewItems.length,
      lastCount: app.latestActionReviewItems.length,
      open: app.actionReviewModalInstance?.isOpen() ?? false,
    },
    railTab: rail.tab,
    commsCount: app.commsFeed.length,
    factionChat: {
      open: rail.tab === 'talk',
      selectedTargetId: rail.contact === ADVISOR_ID ? (app.selectedChatFactionId || null) : rail.contact,
      contact: rail.contact,
      threadCount: rail.contact === ADVISOR_ID ? getAdvisorThread().length : getChatHistoryForFaction(rail.contact).length,
    },
    regions: (() => {
      const moves = refreshRegionMoves(app.state);
      return REGION_PROFILES.map((profile) => {
        const alignment = contestedAssets(app.state).find((asset) => asset.id === profile.assetId)?.alignment ?? 0;
        return { id: profile.assetId, label: profile.label, alignment: round1(alignment), lean: describeLean(alignment), unread: unreadFor(profile.contactId), movedLastQuarter: moves[profile.assetId] ?? 0 };
      });
    })(),
    coordSystem: 'origin top-left, +x right, +y down',
    factions: Object.values(app.state.factions).map((faction) => ({
      id: faction.id,
      name: faction.name,
      type: faction.type,
      capability: getObservedFaction(app.state, app.playerFactionId, faction.id).capability,
      safety: getObservedFaction(app.state, app.playerFactionId, faction.id).safety,
      trust: round1(faction.resources.trust),
      compute: getObservedFaction(app.state, app.playerFactionId, faction.id).compute,
    })),
  };
  return JSON.stringify(payload);
};

export const advanceTime = (ms: number): void => {
  if (!Number.isFinite(ms)) return;
  hooks.render(app.state);
};

declare global {
  interface Window {
    render_game_to_text?: () => string;
    advanceTime?: (ms: number) => void;
  }
}

export const installDebugHooks = (): void => {
  window.toggleTheme = toggleTheme;
  window.render_game_to_text = renderGameToText;
  window.advanceTime = advanceTime;
};
