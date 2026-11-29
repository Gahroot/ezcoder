// Self-tuning slots. `slots` is the most work a machine takes at once; under
// real pressure it takes less: no new job, agent or Goal worker starts while
// free memory is below the reserve or the CPUs are overloaded. Work already
// running is never touched; new work waits in the controller's queue (the node
// answers 429 busy with the reason) and starts once the pressure eases. So
// light jobs run side by side up to `slots`, heavy ones (a test runner that
// fills every core) run fewer at a time, and the owner's own use of the
// machine wins over fleet work. `ezcoder node config --auto-slots off` turns
// it off; --reserve-memory-gb / --max-load tune it.

export interface PressureReading {
  memoryGb: number;
  memoryFreeGb: number;
  /** 1-minute load average per CPU. */
  load: number;
}

export interface PressurePolicy {
  /** false: only `slots` limits work. Default on. */
  autoSlots?: boolean;
  /** Free memory to keep for the machine itself, GB. */
  reserveMemoryGb?: number;
  /** Load per CPU above which no new work starts. */
  maxLoad?: number;
}

/** Default reserve: 8% of memory, between 1 and 4 GB. */
export function defaultReserveMemoryGb(memoryGb: number): number {
  return Math.round(Math.min(4, Math.max(1, memoryGb * 0.08)) * 10) / 10;
}

export const DEFAULT_MAX_LOAD = 1.5;

/** Why no new work should start now (undefined = it may). */
export function pressureReason(r: PressureReading, p: PressurePolicy = {}): string | undefined {
  if (p.autoSlots === false) return undefined;
  const reserve = p.reserveMemoryGb ?? defaultReserveMemoryGb(r.memoryGb);
  if (r.memoryGb > 0 && r.memoryFreeGb < reserve) {
    return `low memory (${r.memoryFreeGb} GB free, keeps ${reserve} GB for the machine)`;
  }
  const maxLoad = p.maxLoad ?? DEFAULT_MAX_LOAD;
  if (r.load > maxLoad) return `CPUs overloaded (load ${r.load} per core, limit ${maxLoad})`;
  return undefined;
}

/** Cached pressure check (readings can cost a subprocess on macOS). */
export class PressureGauge {
  private at = Number.NEGATIVE_INFINITY;
  private last: string | undefined;
  constructor(
    private readonly read: () => PressureReading,
    private readonly policy: () => PressurePolicy,
    private readonly ttlMs = 2000,
    private readonly now: () => number = Date.now,
  ) {}
  reason(): string | undefined {
    const t = this.now();
    if (t - this.at >= this.ttlMs) {
      this.at = t;
      try {
        this.last = pressureReason(this.read(), this.policy());
      } catch {
        this.last = undefined;
      }
    }
    return this.last;
  }
}
