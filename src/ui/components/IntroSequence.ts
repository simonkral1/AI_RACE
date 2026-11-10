/**
 * IntroSequence — the opening: four narrative beats, an optional mechanics beat,
 * then a full-screen faction select.
 *
 * One key press moves from beat to beat (lines within a beat stagger in on their
 * own). Faction look and copy come from `../factionIdentity.ts`.
 */

import '../styles/intro.css';
import { FACTION_TEMPLATES, type FactionTemplate } from '../../data/factions.js';
import {
  FACTION_ORDER,
  factionSigil,
  factionStyleVars,
  getFactionIdentity,
  type FactionIdentity,
} from '../factionIdentity.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface IntroCallbacks {
  /** Called when the player finishes the intro and picks a faction. */
  onComplete: (selectedFactionId: string) => void;
  /** Called if the player skips straight to faction select. */
  onSkip: () => void;
}

export interface IntroOpenOptions {
  /** If false, skip briefing pages and open directly on faction selection. */
  showBriefing?: boolean;
}

interface IntroBeat {
  id: string;
  label: string;
  title: string;
  lines: string[];
}

// ── Script ─────────────────────────────────────────────────────────────────────

const NARRATIVE_BEATS: IntroBeat[] = [
  {
    id: 'opening',
    label: 'Classified. Eyes only',
    title: 'The year is 2026',
    lines: [
      'The server halls never go dark. Somewhere in Virginia, in Zhongguancun, in a rented warehouse outside Austin, the GPUs run every second of every night.',
      'They are training something that can read, reason, code and persuade. It gets better every ninety days, and no one fully understands why.',
      'Governments have called for pauses, signed frameworks, convened summits. None of it has slowed a single training run.',
      'This is the race nobody chose to start. And nobody knows how to stop it.',
    ],
  },
  {
    id: 'stakes',
    label: 'The threshold',
    title: 'What arrives first',
    lines: [
      'The experts disagree on almost everything except this: whoever launches a genuinely general AI system first holds an advantage unlike anything in history.',
      'Economic weight. Scientific speed. Military edge. The lab or government that gets there first writes the rules for everyone after.',
      'But a system built fast is a system checked slowly. Each new generation is stronger than anyone has had time to validate, and that gap between what it can do and what is known about it is where catastrophe lives.',
      'Nobody can see the gap exactly. You will have a range, and a decision.',
    ],
  },
  {
    id: 'players',
    label: 'The principals',
    title: 'Five factions, one race',
    lines: [
      'Three private laboratories are close enough to the frontier to matter. Two governments have decided they cannot watch from the sidelines.',
      'They do not share ambitions or constraints. Some publish everything. Some steal. Some license, restrict and negotiate.',
      'You will lead one of them. Every other faction is an AI agent with its own plans, and none of them will wait for you.',
      'Announcing a launch opens a two-quarter window for rivals to respond. A successful launch wins the race. A failed one can end it for everyone.',
    ],
  },
  {
    id: 'role',
    label: 'Your role',
    title: 'Director',
    lines: [
      'Each quarter you decide where your compute goes and what you want done, in plain language. Your analyst checks the plan against the rules before anything happens.',
      'Between quarters, events break: a whistleblower, a hardware embargo, a rival breakthrough. Your choices come back later as investigations and obligations.',
      'Ask your analyst for counsel at any time. The map shows what is known, and intelligence shows what is true, with a date on it.',
      'One more thing, Director: the aim is not only to win. It is to win in a world that is still there afterwards.',
    ],
  },
];

const MECHANICS_BEAT: IntroBeat = {
  id: 'mechanics',
  label: 'Optional',
  title: 'How it works',
  lines: [
    'Each turn is one quarter. You split your compute between capability, safety and products. Capability moves you toward AGI, safety work builds assurance, and products earn the capital that pays for both.',
    'You issue moves in plain language, and the game checks them against the rules before they run.',
    'New systems are unvalidated. Every generation you unlock lowers your assurance, and safety work has to win it back. Launch risk is shown as a range, and the true value can sit anywhere inside it.',
    'Every other faction is an AI agent making its own plans, deals and threats.',
  ],
};

const STORAGE_KEY = 'agi_race_intro_seen';

// ── Helpers ────────────────────────────────────────────────────────────────────

const hasSeenIntro = (): boolean => localStorage.getItem(STORAGE_KEY) === 'true';
const markIntroSeen = (): void => localStorage.setItem(STORAGE_KEY, 'true');

export const resetIntroSeen = (): void => localStorage.removeItem(STORAGE_KEY);

const pad2 = (n: number): string => String(n).padStart(2, '0');

interface StartMetric {
  key: string;
  label: string;
  value: (f: FactionTemplate) => number;
}

const START_METRICS: StartMetric[] = [
  { key: 'compute', label: 'Compute', value: (f) => f.resources.compute },
  { key: 'capital', label: 'Capital', value: (f) => f.resources.capital },
  { key: 'influence', label: 'Influence', value: (f) => f.resources.influence },
  { key: 'trust', label: 'Trust', value: (f) => f.resources.trust },
  { key: 'cyber', label: 'Cyber', value: (f) => f.resources.cybersecurity },
];

const fieldAverage = (metric: StartMetric): number =>
  FACTION_TEMPLATES.reduce((sum, f) => sum + metric.value(f), 0) / Math.max(1, FACTION_TEMPLATES.length);

// ── Component ──────────────────────────────────────────────────────────────────

type View = { kind: 'beat'; beat: IntroBeat; index: number } | { kind: 'select' };

export class IntroSequence {
  private el: HTMLElement;
  private beatIndex = 0;
  private showingMechanics = false;
  private showingFactionSelect = false;
  private selectedFactionId: string | null = null;
  private callbacks: IntroCallbacks;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(container: HTMLElement, callbacks: IntroCallbacks) {
    this.el = container;
    this.callbacks = callbacks;
  }

  /** Returns true if the intro should show (player hasn't seen it). */
  static shouldShow(): boolean {
    return !hasSeenIntro();
  }

  /** Mount and begin the intro. */
  open(options: IntroOpenOptions = {}): void {
    const showBriefing = options.showBriefing ?? true;
    this.beatIndex = 0;
    this.showingMechanics = false;
    this.selectedFactionId = null;
    this.unbindKeys();
    if (showBriefing) {
      this.renderBeat();
    } else {
      this.callbacks.onSkip();
      this.showFactionSelect();
    }
    this.el.classList.remove('is-hidden');
    this.bindKeys();
  }

  /** Tear down. */
  close(): void {
    this.el.classList.add('is-hidden');
    this.unbindKeys();
  }

  // ── Keys ───────────────────────────────────────────────────────────────────

  private bindKeys(): void {
    this.keyHandler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const onButton = !!target?.closest?.('.intro-btn');

      if (this.showingFactionSelect) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          this.moveSelection(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          this.moveSelection(-1);
        } else if ((e.key === 'Enter' || e.key === ' ') && !onButton) {
          e.preventDefault();
          this.completeFactionSelection();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.backToBriefing();
        }
        return;
      }

      if ((e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') && !(onButton && e.key !== 'ArrowRight')) {
        e.preventDefault();
        this.advance();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.goBack();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.skipToFactionSelect();
      }
    };
    document.addEventListener('keydown', this.keyHandler);
  }

  private unbindKeys(): void {
    if (this.keyHandler) {
      document.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  // ── Navigation ─────────────────────────────────────────────────────────────

  private advance(): void {
    if (this.showingMechanics) {
      this.showFactionSelect();
      return;
    }
    if (this.beatIndex < NARRATIVE_BEATS.length - 1) {
      this.beatIndex++;
      this.renderBeat();
    } else {
      this.showFactionSelect();
    }
  }

  private goBack(): void {
    if (this.showingMechanics) {
      this.showingMechanics = false;
      this.renderBeat();
    } else if (this.beatIndex > 0) {
      this.beatIndex--;
      this.renderBeat();
    }
  }

  private skipToFactionSelect(): void {
    this.callbacks.onSkip();
    this.showFactionSelect();
  }

  private backToBriefing(): void {
    this.beatIndex = NARRATIVE_BEATS.length - 1;
    this.showingMechanics = false;
    this.renderBeat();
  }

  // ── Beats ──────────────────────────────────────────────────────────────────

  private currentView(): View {
    return this.showingMechanics
      ? { kind: 'beat', beat: MECHANICS_BEAT, index: NARRATIVE_BEATS.length }
      : { kind: 'beat', beat: NARRATIVE_BEATS[this.beatIndex], index: this.beatIndex };
  }

  private renderBeat(): void {
    const view = this.currentView();
    if (view.kind !== 'beat') return;
    const { beat } = view;
    this.showingFactionSelect = false;

    const total = NARRATIVE_BEATS.length;
    const isRole = !this.showingMechanics && this.beatIndex === total - 1;
    const isFirst = !this.showingMechanics && this.beatIndex === 0;
    const indexLabel = this.showingMechanics
      ? 'Mechanics'
      : `${pad2(this.beatIndex + 1)}<span> / ${pad2(total)}</span>`;
    const primaryLabel = this.showingMechanics || isRole ? 'Choose faction' : 'Continue';

    const ticks = NARRATIVE_BEATS.map((b, i) => {
      const state = this.showingMechanics || i < this.beatIndex ? 'done' : i === this.beatIndex ? 'active' : '';
      return `<span class="intro-tick ${state ? `intro-tick--${state}` : ''}" aria-label="Beat ${i + 1}: ${b.title}"></span>`;
    }).join('');

    this.el.innerHTML = `
      <div class="intro-stage intro-stage--beat" data-beat="${beat.id}">
        <div class="intro-stage__backdrop" aria-hidden="true"></div>
        ${this.showingMechanics ? '' : `<div class="intro-ghost" aria-hidden="true">${pad2(this.beatIndex + 1)}</div>`}
        <header class="intro-top">
          <span class="intro-wordmark">AGI Race</span>
          <button class="intro-btn intro-btn--skip" title="Skip to faction select (Esc)">Skip Intro</button>
        </header>
        <main class="intro-beat">
          <div class="intro-beat__index">${indexLabel}</div>
          <div class="intro-label">${beat.label}</div>
          <h2 class="intro-title">${beat.title}</h2>
          <div class="intro-lines">
            ${beat.lines.map((line, i) => `<p class="intro-line" style="--i:${i}">${line}</p>`).join('')}
          </div>
        </main>
        <footer class="intro-foot">
          <div class="intro-ticks" role="presentation">${ticks}</div>
          <div class="intro-actions">
            ${isFirst ? '' : '<button class="intro-btn intro-btn--ghost intro-btn--prev">Back</button>'}
            ${isRole ? '<button class="intro-btn intro-btn--ghost intro-btn--mechanics">How it works</button>' : ''}
            <button class="intro-btn intro-btn--next">${primaryLabel}</button>
          </div>
          <div class="intro-hint"><kbd>Space</kbd> continue <i></i> <kbd>←</kbd> back <i></i> <kbd>Esc</kbd> skip</div>
        </footer>
      </div>
    `;

    this.el.querySelector('.intro-btn--next')?.addEventListener('click', () => this.advance());
    this.el.querySelector('.intro-btn--prev')?.addEventListener('click', () => this.goBack());
    this.el.querySelector('.intro-btn--skip')?.addEventListener('click', () => this.skipToFactionSelect());
    this.el.querySelector('.intro-btn--mechanics')?.addEventListener('click', () => {
      this.showingMechanics = true;
      this.renderBeat();
    });
  }

  // ── Faction select ─────────────────────────────────────────────────────────

  private templates(): FactionTemplate[] {
    return FACTION_ORDER.map((id) => FACTION_TEMPLATES.find((t) => t.id === id)).filter(
      (t): t is FactionTemplate => !!t,
    );
  }

  private showFactionSelect(): void {
    this.showingFactionSelect = true;
    const all = this.templates();
    const labs = all.filter((f) => f.type === 'lab');
    const govs = all.filter((f) => f.type === 'government');

    this.el.innerHTML = `
      <div class="intro-stage intro-stage--select">
        <div class="intro-stage__backdrop" aria-hidden="true"></div>
        <header class="intro-top intro-top--select">
          <div>
            <div class="intro-label">Choose your faction</div>
            <h2 class="intro-title intro-title--select">Who will you lead?</h2>
          </div>
          <p class="intro-top__note">Labs build the frontier and race to launch. Governments shape the race from outside.</p>
        </header>
        <section class="intro-roster" role="radiogroup" aria-label="Factions">
          <div class="intro-roster__group intro-roster__group--labs">
            <div class="intro-roster__heading">Laboratories</div>
            <div class="intro-roster__cards">${labs.map((f) => this.renderCard(f)).join('')}</div>
          </div>
          <div class="intro-roster__group intro-roster__group--govs">
            <div class="intro-roster__heading">Governments</div>
            <div class="intro-roster__cards">${govs.map((f) => this.renderCard(f)).join('')}</div>
          </div>
        </section>
        <section class="intro-detail" aria-live="polite"></section>
        <footer class="intro-foot intro-foot--select">
          <button class="intro-btn intro-btn--ghost intro-btn--back">← Back to Briefing</button>
          <div class="intro-hint"><kbd>←</kbd><kbd>→</kbd> move <i></i> <kbd>Enter</kbd> confirm</div>
          <button class="intro-btn intro-btn--start" aria-disabled="true">Enter Campaign</button>
        </footer>
      </div>
    `;

    const cards = this.el.querySelectorAll<HTMLElement>('.intro-faction');
    for (const card of cards) {
      card.addEventListener('click', () => {
        const fid = card.dataset.faction;
        if (fid) this.selectFaction(fid, false);
      });
      card.addEventListener('dblclick', () => {
        const fid = card.dataset.faction;
        if (fid) {
          this.selectFaction(fid, false);
          this.completeFactionSelection();
        }
      });
    }
    this.el.querySelector('.intro-btn--start')?.addEventListener('click', () => this.completeFactionSelection());
    this.el.querySelector('.intro-btn--back')?.addEventListener('click', () => this.backToBriefing());

    this.paintSelection(false);
  }

  private renderCard(f: FactionTemplate): string {
    const id = getFactionIdentity(f.id);
    return `
      <button class="intro-faction" type="button" role="radio" aria-checked="false" tabindex="-1"
              data-faction="${f.id}" style="${factionStyleVars(f.id)}">
        <span class="intro-faction__sigil">${factionSigil(f.id, 40)}</span>
        <span class="intro-faction__body">
          <strong class="intro-faction__name">${id.name}</strong>
          <span class="intro-faction__tagline">${id.tagline}</span>
        </span>
        <span class="intro-faction__meta">
          <span class="intro-faction__kind">${id.kindLabel}</span>
          <span class="intro-faction__difficulty intro-faction__difficulty--${id.difficulty.toLowerCase()}">${id.difficulty}</span>
        </span>
      </button>
    `;
  }

  private moveSelection(delta: number): void {
    const order = FACTION_ORDER as readonly string[];
    const current = this.selectedFactionId ? order.indexOf(this.selectedFactionId) : delta > 0 ? -1 : 0;
    const next = (current + delta + order.length) % order.length;
    this.selectFaction(order[next], true);
  }

  private selectFaction(id: string, focus: boolean): void {
    this.selectedFactionId = id;
    this.paintSelection(true);
    const stage = this.el.querySelector<HTMLElement>('.intro-stage--select');
    if (stage && stage.scrollHeight > stage.clientHeight + 4) {
      this.el.querySelector('.intro-detail')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    if (focus) this.el.querySelector<HTMLElement>(`.intro-faction[data-faction="${id}"]`)?.focus();
  }

  private paintSelection(animate: boolean): void {
    const selected = this.selectedFactionId;
    const cards = this.el.querySelectorAll<HTMLElement>('.intro-faction');
    cards.forEach((card, i) => {
      const on = card.dataset.faction === selected;
      card.classList.toggle('intro-faction--selected', on);
      card.setAttribute('aria-checked', String(on));
      card.tabIndex = on || (!selected && i === 0) ? 0 : -1;
    });

    const stage = this.el.querySelector<HTMLElement>('.intro-stage--select');
    const startBtn = this.el.querySelector<HTMLElement>('.intro-btn--start');
    const detail = this.el.querySelector<HTMLElement>('.intro-detail');
    if (!stage || !detail || !startBtn) return;

    startBtn.setAttribute('aria-disabled', String(!selected));
    if (selected) {
      stage.setAttribute('style', factionStyleVars(selected));
      stage.dataset.selected = selected;
      startBtn.textContent = 'Enter Campaign';
      detail.innerHTML = this.renderDetail(selected, animate);
    } else {
      stage.removeAttribute('style');
      delete stage.dataset.selected;
      detail.innerHTML = this.renderEmptyDetail();
    }
  }

  private renderEmptyDetail(): string {
    return `
      <div class="intro-detail__inner intro-detail__inner--empty">
        <div class="intro-empty__lead">Pick a faction to see how it plays.</div>
        <div class="intro-empty__cols">
          <div><strong>Laboratories</strong><span>Train the frontier model, manage assurance, and choose when to launch. Start here if you are new.</span></div>
          <div><strong>Governments</strong><span>Hold no frontier model. Win through licences, export controls, alliances and the labs you back.</span></div>
          <div><strong>Difficulty</strong><span>Standard factions have a direct path to launch. Advanced factions win through other people.</span></div>
        </div>
      </div>
    `;
  }

  private renderDetail(id: string, animate: boolean): string {
    const f: FactionIdentity = getFactionIdentity(id);
    const tpl = FACTION_TEMPLATES.find((t) => t.id === id);
    const p = f.posture;
    const labels = f.postureLabels;

    const tiles = tpl
      ? START_METRICS.map((m) => {
          const v = m.value(tpl);
          const avg = fieldAverage(m);
          const diff = Math.round(v - avg);
          const tone = diff >= 5 ? 'above' : diff <= -5 ? 'below' : 'level';
          const note = tone === 'level' ? 'par' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}`;
          return `
            <div class="intro-tile intro-tile--${tone}" title="${m.label}: ${v}, field average ${Math.round(avg)}">
              <span class="intro-tile__label">${m.label}</span>
              <span class="intro-tile__value">${v}</span>
              <span class="intro-tile__bar"><i style="width:${v}%"></i><b style="left:${avg}%"></b></span>
              <span class="intro-tile__note">${note}</span>
            </div>`;
        }).join('')
      : '';

    const postureParts = (['capability', 'safety', 'products'] as const)
      .map(
        (slot) =>
          `<span class="intro-posture__seg intro-posture__seg--${slot}" style="flex:${p[slot]}"><i>${p[slot]}</i></span>`,
      )
      .join('');
    const postureKey = (['capability', 'safety', 'products'] as const)
      .map((slot) => `<span class="intro-posture__key intro-posture__key--${slot}">${labels[slot]}</span>`)
      .join('');

    return `
      <div class="intro-detail__inner ${animate ? 'is-entering' : ''}" data-faction="${f.id}">
        <div class="intro-detail__col intro-detail__col--who">
          <div class="intro-detail__head">
            <span class="intro-detail__sigil">${factionSigil(f.id, 44)}</span>
            <div>
              <h3 class="intro-detail__name">${f.name}</h3>
              <div class="intro-detail__chips">
                <span class="intro-chip">${f.kindLabel}</span>
                <span class="intro-chip intro-chip--${f.difficulty.toLowerCase()}">${f.difficulty}</span>
              </div>
            </div>
          </div>
          <p class="intro-detail__summary">${f.summary}</p>
          <div class="intro-detail__block">
            <div class="intro-detail__k">How you win</div>
            <p>${f.howToWin}</p>
          </div>
        </div>
        <div class="intro-detail__col intro-detail__col--traits">
          <div class="intro-detail__block">
            <div class="intro-detail__k">Strengths</div>
            <ul class="intro-list intro-list--plus">${f.strengths.map((s) => `<li>${s}</li>`).join('')}</ul>
          </div>
          <div class="intro-detail__block">
            <div class="intro-detail__k">What is hard</div>
            <ul class="intro-list intro-list--minus">${f.risks.map((s) => `<li>${s}</li>`).join('')}</ul>
          </div>
        </div>
        <div class="intro-detail__col intro-detail__col--start">
          <div class="intro-detail__block">
            <div class="intro-detail__k">Starting position <em>tick = field average</em></div>
            <div class="intro-tiles">${tiles}</div>
          </div>
          <div class="intro-detail__block">
            <div class="intro-detail__k">Default compute split <em>move up to 30 a quarter</em></div>
            <div class="intro-posture">${postureParts}</div>
            <div class="intro-posture__keys">${postureKey}</div>
          </div>
          <div class="intro-detail__block intro-trait">
            <div class="intro-detail__k">${f.trait.name}</div>
            <p>${f.trait.description}</p>
          </div>
        </div>
      </div>
    `;
  }

  private completeFactionSelection(): void {
    if (!this.selectedFactionId) {
      const roster = this.el.querySelector('.intro-roster');
      roster?.classList.remove('is-nudged');
      void (roster as HTMLElement | null)?.offsetWidth;
      roster?.classList.add('is-nudged');
      return;
    }
    markIntroSeen();
    this.close();
    this.callbacks.onComplete(this.selectedFactionId);
  }
}
