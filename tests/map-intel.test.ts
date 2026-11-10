import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/core/state.js';
import {
  type AgreementKind,
  ensureCampaignState,
  proposeAgreement,
  recordIntelligence,
  respondToAgreement,
} from '../src/core/campaign.js';
import {
  agreementDirective,
  assetCard,
  bandWord,
  describeObserved,
  factionFacts,
  legalAgreementKinds,
  liveFacts,
  regionCard,
  tensionWord,
} from '../src/ui/map/intel.js';
import { arcTooltip, cardTooltip, factionTooltip } from '../src/ui/map/cards.js';

const KINDS: AgreementKind[] = ['compute_access', 'joint_evaluation', 'deployment_pause'];
const clone = <T>(value: T): T => structuredClone(value);

describe('map intel: what the player may know', () => {
  it('bands unknown numbers and keeps ranges', () => {
    expect(bandWord(85)).toBe('Very high');
    expect(bandWord(5)).toBe('Very low');
    expect(describeObserved('40–60')).toBe('40–60');
    expect(describeObserved('47')).toBe('Moderate (47)');
    expect(describeObserved('Unverified')).toBe('Unverified');
    expect(tensionWord(5)).toBe('Calm');
    expect(tensionWord(70)).toBe('Hostile');
  });

  it('shows a rival as ranges and unknowns until intel arrives', () => {
    const s = createInitialState();
    const before = factionFacts(s, 'us_lab_a', 'cn_lab')!;
    expect(before.know.find((f) => f.label === 'Capability')!.value).toMatch(/^\d+–\d+$/);
    expect(before.know.find((f) => f.label === 'Assurance')!.value).toBe('Unverified');
    expect(before.know.find((f) => f.label === 'Research goal')!.value).toBe('Unknown');
    expect(before.intelSource).toBe('Public estimate');
    expect(before.launchRisk).toEqual({ text: 'Unknown', source: null, known: false });
    // The generation of a lab is public
    expect(before.generation).toBe(0);

    s.turn = 3;
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'inspection');
    s.turn = 4;
    const after = factionFacts(s, 'us_lab_a', 'cn_lab')!;
    expect(after.know.find((f) => f.label === 'Assurance')!.value).not.toBe('Unverified');
    expect(after.intelSource).toBe('inspection');
    expect(after.intelAge).toBe('1 quarter ago');
    expect(after.launchRisk!.known).toBe(true);
    expect(after.launchRisk!.source).toBe('inspection');
  });

  it('never exposes the true launch point: only the band', () => {
    const s = createInitialState();
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'espionage');
    const facts = factionFacts(s, 'us_lab_a', 'cn_lab')!;
    expect(JSON.stringify(facts)).not.toMatch(/point/);
    expect(facts.launchRisk!.text).toMatch(/^\d+–\d+%$/);
  });

  it('gives the player an own summary with exact figures and no actions', () => {
    const s = createInitialState();
    const own = factionFacts(s, 'us_lab_a', 'us_lab_a')!;
    expect(own.isPlayer).toBe(true);
    expect(own.relationship).toBeNull();
    expect(own.offers).toEqual([]);
    expect(own.intelSource).toBe('Internal records');
    expect(own.launchRisk!.source).toBe('your records');
  });

  it('lists only agreement kinds that are legal now, matching proposeAgreement', () => {
    const s = createInitialState();
    for (const proposer of Object.keys(s.factions)) {
      for (const target of Object.keys(s.factions)) {
        const legal = new Set(legalAgreementKinds(s, proposer, target));
        for (const kind of KINDS) {
          const probe = clone(s);
          const accepted = proposeAgreement(probe, proposer, target, kind) !== null;
          expect(legal.has(kind), `${proposer} -> ${target}: ${kind}`).toBe(accepted);
        }
      }
    }
  });

  it('stops offering a kind once it is pending or active, and after two offers a turn', () => {
    const s = createInitialState();
    expect(legalAgreementKinds(s, 'us_gov', 'us_lab_a')).toContain('compute_access');
    const offer = proposeAgreement(s, 'us_gov', 'us_lab_a', 'compute_access')!;
    expect(legalAgreementKinds(s, 'us_gov', 'us_lab_a')).not.toContain('compute_access');
    respondToAgreement(s, offer.id, 'us_lab_a', true);
    const facts = factionFacts(s, 'us_gov', 'us_lab_a')!;
    expect(facts.relationship!.agreements).toHaveLength(1);
    expect(facts.relationship!.agreements[0].quartersLeft).toBeGreaterThan(0);
    proposeAgreement(s, 'us_gov', 'cn_gov', 'joint_evaluation');
    expect(legalAgreementKinds(s, 'us_gov', 'cn_gov')).toEqual([]);
    // A lab cannot offer compute access: it needs a government supplier
    expect(legalAgreementKinds(createInitialState(), 'us_lab_a', 'us_gov')).not.toContain('compute_access');
  });

  it('turns an agreement offer into a plain directive sentence', () => {
    const s = createInitialState();
    expect(agreementDirective(s, 'joint_evaluation', 'cn_lab')).toContain('DeepCent');
    expect(agreementDirective(s, 'deployment_pause', 'cn_lab')).toMatch(/pause/i);
  });
});

describe('map intel: assets, regions and the living layer', () => {
  it('describes an asset with owner, benefit and one or two plain orders', () => {
    const s = createInitialState();
    const asset = ensureCampaignState(s).assets.find((a) => a.id === 'shanghai_compute')!;
    const card = assetCard(s, 'us_lab_a', asset as never);
    expect(card.control).toBe('PRC Executive');
    expect(card.gives).toMatch(/compute/i);
    expect(card.orders.length).toBeGreaterThanOrEqual(1);
    expect(card.orders.length).toBeLessThanOrEqual(2);
    expect(card.orders[0]).toMatch(/^Lease compute from the Shanghai compute cluster$/);
    const own = assetCard(s, 'us_gov', ensureCampaignState(s).assets.find((a) => a.id === 'us_market')! as never);
    expect(own.orders[0]).toMatch(/assurance standards/);
  });

  it('feature-detects region alignment', () => {
    const s = createInitialState();
    // The engine now ships the contested regions with an alignment; a state without the asset still reads as untracked.
    expect(regionCard(s, 'us_lab_a', 'gulf')!.alignment).toBe(5);
    ensureCampaignState(s).assets = ensureCampaignState(s).assets.filter((a) => a.id !== 'gulf_compute');
    const bare = regionCard(s, 'us_lab_a', 'gulf')!;
    expect(bare.alignment).toBeNull();
    expect(bare.orders).toContain('Lease compute from the Gulf cluster');
    ensureCampaignState(s).assets.push({
      id: 'gulf_compute', name: 'Gulf compute cluster', kind: 'compute', ownerId: 'us_gov', region: 'US',
      longitude: 50, latitude: 24, description: 'Gulf capacity.', alignment: 60,
    } as never);
    const aligned = regionCard(s, 'us_lab_a', 'gulf')!;
    expect(aligned.alignment).toBe(60);
    expect(aligned.control).toMatch(/US/);
    expect(aligned.note).toContain('Gulf compute cluster');
  });

  it('lights the living layer only when the engine data exists and the player may see it', () => {
    const s = createInitialState();
    expect(liveFacts(s, 'us_lab_a', 'us_lab_b')).toEqual({ trainingRun: null, deploymentIn: null });
    const campaign = ensureCampaignState(s) as unknown as { factions: Record<string, Record<string, unknown>> };
    campaign.factions.us_lab_a.trainingRun = { endTurn: s.turn + 2 };
    campaign.factions.cn_lab.trainingRun = { endTurn: s.turn + 2 };
    expect(liveFacts(s, 'us_lab_a', 'us_lab_a').trainingRun).toEqual({ turnsLeft: 2 });
    // A rival's run stays hidden without fresh intel
    expect(liveFacts(s, 'us_lab_a', 'cn_lab').trainingRun).toBeNull();
    recordIntelligence(s, 'us_lab_a', 'cn_lab', 'espionage');
    expect(liveFacts(s, 'us_lab_a', 'cn_lab').trainingRun).not.toBeNull();
    // A public deployment window is a countdown for everyone
    campaign.factions.us_lab_b.deployment = { announcedTurn: 0, launchTurn: s.turn + 2, status: 'preparing' };
    expect(liveFacts(s, 'us_lab_a', 'us_lab_b').deploymentIn).toBe(2);
  });
});

describe('map tooltips', () => {
  it('carry a name and at most three facts', () => {
    const s = createInitialState();
    const tip = factionTooltip(factionFacts(s, 'us_lab_a', 'cn_lab')!, '#f00');
    expect(tip.title).toBe('DeepCent');
    expect(tip.lines.length).toBeGreaterThanOrEqual(2);
    expect(tip.lines.length).toBeLessThanOrEqual(3);
    const asset = ensureCampaignState(s).assets[0];
    expect(cardTooltip(assetCard(s, 'us_lab_a', asset as never), '#fff').lines).toHaveLength(2);
    const arc = arcTooltip('comms', ['A', 'B'], { message: 'x'.repeat(300), intent: 'Warning' });
    expect(arc.lines[1].length).toBeLessThan(130);
    expect(arcTooltip('tension', ['A', 'B'], { tension: 40 }).lines[0]).toContain('tense');
  });
});
