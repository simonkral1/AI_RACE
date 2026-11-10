/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { createInitialState } from '../../src/core/state.js';
import { ensureCampaignState, recordIntelligence } from '../../src/core/campaign.js';
import { getLaunchRisk, getObservedLaunchRisk } from '../../src/core/risk.js';
import { buildWindowBoard, bandView, timingLabel } from '../../src/ui/launch/windowModel.js';
import { renderLaunchBanner, renderLaunchWindowCard } from '../../src/ui/components/LaunchWindow.js';
import { launchResolutions, parseLaunchLine } from '../../src/ui/launch/launchEvents.js';
import { makeGenerationComplete } from '../helpers/launch.js';
import type { GameState } from '../../src/core/types.js';

const announce = (state: GameState, labId: string, quartersLeft = 2): void => {
  ensureCampaignState(state).factions[labId].deployment = { announcedTurn: state.turn - (2 - quartersLeft), launchTurn: state.turn + quartersLeft, status: 'preparing' };
};

describe('launch window view model', () => {
  it('is empty when no window is open', () => {
    expect(buildWindowBoard(createInitialState(), 'us_lab_a').windows).toEqual([]);
  });

  it('describes a rival window: timing, intel quality, both bands', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 80);
    announce(state, 'us_lab_b', 2);
    recordIntelligence(state, 'us_lab_a', 'us_lab_b', 'inspection');

    const [view] = buildWindowBoard(state, 'us_lab_a').windows;
    expect(view.labId).toBe('us_lab_b');
    expect(view.isPlayer).toBe(false);
    expect(view.quartersLeft).toBe(2);
    expect(view.timing).toBe('in 2 quarters');
    expect(view.intel.source).toBe('Inspection');
    expect(view.intel.hasBand).toBe(true);
    const seen = getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_b')!;
    expect(view.band).toEqual(bandView(seen));
    const own = getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_a')!;
    expect(view.ownBand).toEqual(bandView(own));
    expect(view.own).toBeNull();
  });

  it('says so when there is no intel, and shows a wider band for publication intel', () => {
    const state = createInitialState();
    announce(state, 'cn_lab', 1);
    let [view] = buildWindowBoard(state, 'us_lab_a').windows;
    expect(view.band).toBeNull();
    expect(view.intel.source).toBe('No intel');
    expect(view.intel.hasBand).toBe(false);

    recordIntelligence(state, 'us_lab_a', 'cn_lab', 'publication');
    [view] = buildWindowBoard(state, 'us_lab_a').windows;
    expect(view.intel.source).toBe('Public benchmark');
    const exact = getLaunchRisk(state, 'cn_lab');
    expect(view.band!.width).toBeGreaterThan(Math.round((exact.high - exact.low) * 100));
  });

  it('never carries the hidden true risk', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 70);
    announce(state, 'us_lab_a', 1);
    announce(state, 'us_lab_b', 2);
    recordIntelligence(state, 'us_lab_a', 'us_lab_b', 'espionage');
    const board = buildWindowBoard(state, 'us_lab_a');
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { keys.add(k); walk(v); }
    };
    walk(board);
    for (const hidden of ['point', 'failure', 'riskBias']) expect(keys.has(hidden)).toBe(false);
    // Bands are the engine's observed bands, nothing more precise.
    for (const view of board.windows) expect(view.band).toEqual(bandView(getObservedLaunchRisk(state, 'us_lab_a', view.labId)));
  });

  it('lists the responses open to a lab, with illegal ones disabled and a reason', () => {
    const state = createInitialState();
    announce(state, 'us_lab_b', 2);
    const view = buildWindowBoard(state, 'us_lab_a').windows[0];
    const byKind = Object.fromEntries(view.responses.map((r) => [r.kind, r]));
    expect(Object.keys(byKind).sort()).toEqual(['pause', 'race', 'sabotage', 'share_safety']);
    // Not at generation 4 yet: racing is shown but disabled with the engine's reason.
    expect(byKind.race.disabledReason).toMatch(/AGI breakthrough/);
    expect(byKind.race.order).toBe('Announce an AGI deployment window.');
    expect(byKind.pause.disabledReason).toBeNull();
    expect(byKind.pause.order).toBe('Offer Nexus Labs a deployment pause.');
    expect(byKind.share_safety.cost).toBe('6 capital');
    expect(byKind.share_safety.order).toMatch(/Share our safety work with Nexus Labs/);
    for (const response of view.responses) {
      expect(response.consequence.length).toBeGreaterThan(10);
      expect(response.cost.length).toBeGreaterThan(0);
    }

    makeGenerationComplete(state, 'us_lab_a', 70);
    const ready = buildWindowBoard(state, 'us_lab_a').windows[0].responses.find((r) => r.kind === 'race')!;
    expect(ready.disabledReason).toBeNull();
  });

  it('gives a government an injunction, gated by influence, and no safety sharing', () => {
    const state = createInitialState();
    announce(state, 'us_lab_b', 2);
    state.factions.us_gov.resources.influence = 20;
    let view = buildWindowBoard(state, 'us_gov').windows[0];
    expect(view.responses.some((r) => r.kind === 'share_safety')).toBe(false);
    expect(view.responses.some((r) => r.kind === 'race')).toBe(false);
    const injunction = view.responses.find((r) => r.kind === 'injunction')!;
    expect(injunction.disabledReason).toMatch(/influence/i);
    expect(view.responses.some((r) => r.kind === 'export_controls')).toBe(true);
    expect(view.ownBand).toBeNull();

    state.factions.us_gov.resources.influence = 90;
    view = buildWindowBoard(state, 'us_gov').windows[0];
    expect(view.responses.find((r) => r.kind === 'injunction')!.disabledReason).toBeNull();
    expect(view.responses.find((r) => r.kind === 'injunction')!.order).toMatch(/injunction/i);
  });

  it('turns the card into a pre-launch checklist for your own window', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 60);
    announce(state, 'us_lab_a', 1);
    const [view] = buildWindowBoard(state, 'us_lab_a').windows;
    expect(view.isPlayer).toBe(true);
    expect(view.responses).toEqual([]);
    const own = view.own!;
    expect(own.band).toEqual(bandView(getObservedLaunchRisk(state, 'us_lab_a', 'us_lab_a')));
    expect(own.assuranceNeeded).toBe(90);
    expect(own.narrowing.find((i) => i.id === 'assurance')!.tone).toBe('warn');
    expect(own.licence.some((i) => /no licence/i.test(i.text))).toBe(true);
    expect(own.outcomes.map((o) => o.id)).toEqual(['success', 'contained', 'catastrophe']);
    expect(own.outcomes[1].meaning).toMatch(/cannot relaunch for 4 quarters/);
    expect(own.canLaunch).toBe(false);
    expect(own.launchDisabledReason).toMatch(/opens on turn/);

    state.turn += 1;
    expect(buildWindowBoard(state, 'us_lab_a').windows[0].own!.canLaunch).toBe(true);
  });

  it('explains what breaches a licence when you hold one', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 40);
    announce(state, 'us_lab_a', 1);
    ensureCampaignState(state).agreements.push({
      id: 'lic-1', kind: 'license', proposerId: 'us_gov', targetId: 'us_lab_a', offeredTurn: 0, startTurn: 0, endTurn: 9, status: 'active', grantedCompute: 8,
    });
    const own = buildWindowBoard(state, 'us_lab_a').windows[0].own!;
    expect(own.licence.some((i) => /licence from US Executive/.test(i.text))).toBe(true);
    expect(own.licence.find((i) => i.id === 'breach')!.text).toMatch(/breaches it/);
  });

  it('orders the player\'s own window first and labels timing', () => {
    const state = createInitialState();
    announce(state, 'cn_lab', 1);
    announce(state, 'us_lab_a', 2);
    expect(buildWindowBoard(state, 'us_lab_a').windows.map((w) => w.labId)).toEqual(['us_lab_a', 'cn_lab']);
    expect(timingLabel(0)).toBe('this quarter');
    expect(timingLabel(1)).toBe('in 1 quarter');
  });
});

describe('launch window components', () => {
  it('card buttons write the plain-language order; disabled ones do nothing', () => {
    const state = createInitialState();
    announce(state, 'us_lab_b', 2);
    const board = buildWindowBoard(state, 'us_lab_a');
    const onOrder = vi.fn();
    const card = renderLaunchWindowCard(board, { onOrder, onWithdraw: vi.fn() })!;
    expect(card.id).toBe('launchWindowCard');
    card.querySelector<HTMLButtonElement>('[data-response="pause"]')!.click();
    expect(onOrder).toHaveBeenCalledWith('Offer Nexus Labs a deployment pause.');
    onOrder.mockClear();
    const race = card.querySelector<HTMLButtonElement>('[data-response="race"]')!;
    expect(race.getAttribute('aria-disabled')).toBe('true');
    expect(race.textContent).toMatch(/Unlock the AGI breakthrough/);
    race.click();
    expect(onOrder).not.toHaveBeenCalled();
  });

  it('renders nothing without a window, and a dismissible banner with one', () => {
    expect(renderLaunchWindowCard({ windows: [] }, { onOrder: vi.fn(), onWithdraw: vi.fn() })).toBeNull();
    expect(renderLaunchBanner([], { onOpen: vi.fn(), onDismiss: vi.fn() })).toBeNull();
    const state = createInitialState();
    announce(state, 'cn_lab', 2);
    const views = buildWindowBoard(state, 'us_lab_a').windows;
    const onDismiss = vi.fn();
    const onOpen = vi.fn();
    const banner = renderLaunchBanner(views, { onOpen, onDismiss })!;
    expect(banner.textContent).toMatch(/DeepCent announced a launch in 2 quarters/);
    banner.querySelector<HTMLButtonElement>('[data-launch-banner="open"]')!.click();
    banner.querySelector<HTMLButtonElement>('[data-launch-banner="dismiss"]')!.click();
    expect(onOpen).toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledWith('cn_lab', views[0].announcedTurn);
  });

  it('own card offers launch and withdraw', () => {
    const state = createInitialState();
    makeGenerationComplete(state, 'us_lab_a', 85);
    announce(state, 'us_lab_a', 0);
    const onOrder = vi.fn();
    const onWithdraw = vi.fn();
    const card = renderLaunchWindowCard(buildWindowBoard(state, 'us_lab_a'), { onOrder, onWithdraw })!;
    expect(card.querySelectorAll('[data-outcome]').length).toBe(3);
    card.querySelector<HTMLButtonElement>('[data-launch-action="launch"]')!.click();
    expect(onOrder).toHaveBeenCalledWith('Launch AGI now.');
    card.querySelector<HTMLButtonElement>('[data-launch-action="withdraw"]')!.click();
    expect(onWithdraw).toHaveBeenCalled();
  });
});

describe('launch log lines', () => {
  it('reads outcomes back out of the engine\'s lines', () => {
    const state = createInitialState();
    const lines = [
      'OpenBrain launched AGI (assurance 90 of 90 needed, global safety 60, estimated launch risk 2–8%) and the system held.',
      'Nexus Labs launched AGI (assurance 50 of 90 needed, global safety 40, estimated launch risk 20–44%) and it failed, but the failure was contained.',
      'DeepCent launched AGI (assurance 30 of 90 needed, global safety 40, estimated launch risk 40–70%) and it failed catastrophically.',
      'DeepCent announced a deployment window for turn 9. Rivals have two quarters to respond.',
    ];
    state.log.push(...lines);
    expect(launchResolutions(state).map((r) => [r.labId, r.outcome])).toEqual([
      ['us_lab_a', 'success'], ['us_lab_b', 'contained'], ['cn_lab', 'catastrophe'],
    ]);
    expect(parseLaunchLine(state, lines[3])).toBeNull();
  });
});
