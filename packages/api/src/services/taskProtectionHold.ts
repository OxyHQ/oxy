/**
 * The scale-in protection of the one encode a worker task runs (`taskProtection.ts`): taken when
 * the encode starts, kept until it ends, and given back then, whether it finished or failed.
 *
 * `acquire` asks for the longest protection ECS allows, so a deployment that scales the task's
 * deployment down while the encode runs does not end it (ECS refuses to renew a protection there,
 * `DEPLOYMENT_BLOCKED`). A request ECS refused or did not answer is not forgotten: `maintain`,
 * called on every heartbeat, asks again every {@link PROTECTION_RETRY_MS} until it holds, and
 * renews a held protection once half of it has passed, so a transient error at the start does not
 * leave a multi-hour encode unprotected, and a renewal that is refused is tried again in minutes,
 * not after another half window.
 */

import { setTaskProtection, TASK_PROTECTION_MINUTES } from './taskProtection';

/** How long after a refused or failed request the next one is made. */
export const PROTECTION_RETRY_MS = 5 * 60_000;

const WINDOW_MS = TASK_PROTECTION_MINUTES * 60_000;

export class TaskProtectionHold {
  private wanted = false;
  /** When the protection ECS last accepted lapses; 0 while none is held. */
  private heldUntil = 0;
  /** The earliest the next request is made after a refusal. */
  private retryAt = 0;

  constructor(
    private readonly set: (enabled: boolean) => Promise<boolean> = setTaskProtection,
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = WINDOW_MS,
    private readonly retryMs: number = PROTECTION_RETRY_MS,
  ) {}

  /** Whether an encode wants its task protected (it may not hold the protection yet). */
  get wantsProtection(): boolean {
    return this.wanted;
  }

  /** Protects the task for an encode that starts now. */
  async acquire(): Promise<void> {
    this.wanted = true;
    this.heldUntil = 0;
    this.retryAt = 0;
    await this.request();
  }

  /** Asks again when the protection is not held, or half of it has passed; otherwise does nothing. */
  async maintain(): Promise<void> {
    if (!this.wanted) return;
    const now = this.now();
    if (now < this.retryAt) return;
    if (this.heldUntil !== 0 && now < this.heldUntil - this.windowMs / 2) return;
    await this.request();
  }

  /** Gives the protection back; a task that holds none asks ECS for nothing. */
  async release(): Promise<void> {
    if (!this.wanted) return;
    this.wanted = false;
    this.heldUntil = 0;
    this.retryAt = 0;
    await this.set(false);
  }

  private async request(): Promise<void> {
    const at = this.now();
    let accepted = false;
    try {
      accepted = await this.set(true);
    } catch {
      accepted = false;
    }
    if (accepted) {
      this.heldUntil = at + this.windowMs;
      this.retryAt = 0;
    } else {
      this.retryAt = at + this.retryMs;
    }
  }
}
