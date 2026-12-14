import type { World } from './world';

/**
 * The guided opening and the systems that unlock as the company grows.
 * A new company starts with only lines, vehicles and fares; contracts, stop ratings,
 * breakdowns and the business cycle switch on one at a time, each with a short intro.
 * Everything here depends only on the world's state, so it replays exactly from a seed.
 */

export type Feature = 'contracts' | 'ratings' | 'breakdowns' | 'cycle';
export const FEATURES: readonly Feature[] = ['contracts', 'ratings', 'breakdowns', 'cycle'];

export type StepKey = 'link' | 'fare' | 'vehicle' | 'contract' | 'expand';

export interface Step {
  key: StepKey;
  title: string;
  /** One line under the title in the goal pill. */
  hint: string;
  /** Cash paid the moment the step is done. */
  reward: number;
  /** Shown in the celebration when the step is done. */
  cheer: string;
}

export const STEPS: readonly Step[] = [
  { key: 'link', title: 'Link two towns', hint: 'Tap New line, then two towns', reward: 0, cheer: 'Your first line is open' },
  { key: 'fare', title: 'Earn your first fare', hint: 'Your train is on its way', reward: 0, cheer: 'First fare collected' },
  { key: 'vehicle', title: 'Add a second vehicle', hint: 'More trains, more fares', reward: 100_000, cheer: 'Fleet doubled' },
  { key: 'contract', title: 'Take a contract', hint: 'Contracts pay a bonus', reward: 0, cheer: 'Contract signed' },
  { key: 'expand', title: 'Link a third town', hint: 'Grow your network', reward: 150_000, cheer: 'Network growing' },
];

/** Month each system switches on by itself, whatever the player has done. */
export const UNLOCK_MONTH: Record<Feature, number> = { contracts: 4, ratings: 9, breakdowns: 18, cycle: 30 };

/** Short intro cards, shown once when a system switches on. */
export const FEATURE_INTRO: Record<Feature, { title: string; text: string }> = {
  contracts: {
    title: 'Contracts are open',
    text: 'Towns and industries now offer contracts. Finish one before its deadline for a cash bonus. Missing one costs a little.',
  },
  ratings: {
    title: 'Stop ratings',
    text: 'Every stop now has a rating. Frequent, roomy, new and fast service draws more passengers and more cargo. Tap a stop to see what helps.',
  },
  breakdowns: {
    title: 'Breakdowns',
    text: 'Vehicles now break down now and then, more often as they age. Renew old ones from their line to keep things moving.',
  },
  cycle: {
    title: 'Booms and recessions',
    text: 'The economy now has ups and downs. A boom brings more travel and output, a recession less. Keep some cash aside.',
  },
};

export class Progress {
  /** Index into STEPS of the current step; STEPS.length once the opening is done. */
  step = 0;
  unlocked: Feature[] = [];

  get done(): boolean {
    return this.step >= STEPS.length;
  }

  get current(): Step | null {
    return STEPS[this.step] ?? null;
  }

  has(f: Feature): boolean {
    return this.unlocked.includes(f);
  }

  /** Skip the opening and switch everything on (tests, and companies saved before it existed). */
  finishAll(): void {
    this.step = STEPS.length;
    this.unlocked = [...FEATURES];
  }

  unlock(w: World, f: Feature): void {
    if (this.has(f)) return;
    this.unlocked.push(f);
    w.events.push({ type: 'unlock', feature: f });
    if (f === 'contracts') w.desk.open(w);
  }

  /** Has the current step been reached? */
  private met(w: World, key: StepKey): boolean {
    switch (key) {
      case 'link':
        return w.lines.some((l) => w.vehiclesOn(l.id).length > 0);
      case 'fare':
        return w.delivered + w.deliveredCargo > 0;
      case 'vehicle':
        return w.vehicles.length >= 2;
      case 'contract':
        return w.desk.active.length > 0 || w.desk.done > 0;
      case 'expand':
        return w.servedTowns().size >= 3;
    }
  }

  /** Called a few times a second: finish steps that are met, paying their reward. */
  check(w: World): void {
    for (let guard = 0; guard < STEPS.length && !this.done; guard++) {
      const s = STEPS[this.step];
      if (!this.met(w, s.key)) break;
      this.step++;
      if (s.reward > 0) w.econ.earn('contracts', s.reward);
      w.events.push({ type: 'step', step: this.step - 1, reward: s.reward });
      // Taking a contract is the fourth step: open the desk as the third is done.
      if (STEPS[this.step]?.key === 'contract') this.unlock(w, 'contracts');
    }
  }

  /** Month end: systems that switch on with time. */
  closeMonth(w: World): void {
    for (const f of FEATURES) if (w.month >= UNLOCK_MONTH[f]) this.unlock(w, f);
  }

  save(): unknown {
    return { step: this.step, unlocked: this.unlocked };
  }

  load(d: { step: number; unlocked: Feature[] }): void {
    this.step = d.step;
    this.unlocked = d.unlocked.slice();
  }
}
