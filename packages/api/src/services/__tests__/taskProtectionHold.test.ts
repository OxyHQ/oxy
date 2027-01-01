import { PROTECTION_RETRY_MS, TaskProtectionHold } from '../taskProtectionHold';

const WINDOW_MS = 60 * 60_000;

function hold(answers: Array<boolean | Error> = []) {
  const calls: boolean[] = [];
  let at = 1_000_000;
  const set = jest.fn(async (enabled: boolean) => {
    calls.push(enabled);
    const answer = enabled && answers.length ? (answers.shift() as boolean | Error) : true;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const holder = new TaskProtectionHold(set, () => at, WINDOW_MS, PROTECTION_RETRY_MS);
  return { holder, calls, advance: (ms: number) => (at += ms) };
}

describe('TaskProtectionHold', () => {
  it('protects when the encode starts and gives the protection back when it ends', async () => {
    const { holder, calls } = hold();
    await holder.acquire();
    expect(holder.wantsProtection).toBe(true);
    await holder.release();
    expect(holder.wantsProtection).toBe(false);
    expect(calls).toEqual([true, false]);
  });

  it('asks ECS for nothing when no encode wanted protection', async () => {
    const { holder, calls } = hold();
    await holder.maintain();
    await holder.release();
    expect(calls).toEqual([]);
  });

  it('leaves a held protection alone until half of it has passed, then renews it', async () => {
    const { holder, calls, advance } = hold();
    await holder.acquire();
    advance(WINDOW_MS / 2 - 1);
    await holder.maintain();
    expect(calls).toEqual([true]);
    advance(1);
    await holder.maintain();
    expect(calls).toEqual([true, true]);
    // The renewal restarted the window.
    advance(WINDOW_MS / 2 - 1);
    await holder.maintain();
    expect(calls).toEqual([true, true]);
  });

  it('asks again soon after a refusal, not after another half window', async () => {
    const { holder, calls, advance } = hold([false, false, true]);
    await holder.acquire();
    expect(calls).toEqual([true]);

    advance(PROTECTION_RETRY_MS - 1);
    await holder.maintain();
    expect(calls).toEqual([true]);

    advance(1);
    await holder.maintain();
    expect(calls).toEqual([true, true]);

    advance(PROTECTION_RETRY_MS);
    await holder.maintain();
    expect(calls).toEqual([true, true, true]);

    // Held now: nothing more until half the window has passed.
    advance(PROTECTION_RETRY_MS * 3);
    await holder.maintain();
    expect(calls).toEqual([true, true, true]);
  });

  it('retries a refused renewal of a protection that is still held, before it lapses', async () => {
    const { holder, calls, advance } = hold([true, false, true]);
    await holder.acquire();
    advance(WINDOW_MS / 2);
    await holder.maintain();
    expect(calls).toEqual([true, true]);

    advance(PROTECTION_RETRY_MS);
    await holder.maintain();
    expect(calls).toEqual([true, true, true]);
  });

  it('treats an agent that throws as a refusal', async () => {
    const { holder, calls, advance } = hold([new Error('boom'), true]);
    await expect(holder.acquire()).resolves.toBeUndefined();
    advance(PROTECTION_RETRY_MS);
    await holder.maintain();
    expect(calls).toEqual([true, true]);
  });

  it('gives a protection back that was never granted, and stops asking', async () => {
    const { holder, calls, advance } = hold([false]);
    await holder.acquire();
    await holder.release();
    advance(PROTECTION_RETRY_MS * 2);
    await holder.maintain();
    expect(calls).toEqual([true, false]);
  });

  it('starts fresh for the next encode', async () => {
    const { holder, calls, advance } = hold();
    await holder.acquire();
    await holder.release();
    advance(10);
    await holder.acquire();
    expect(calls).toEqual([true, false, true]);
  });
});
