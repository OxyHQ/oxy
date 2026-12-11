import { probeVideoMetadataBacklog, type VideoCandidate } from '../video-metadata-probe';

/** Pages of candidates, oldest first, as the keyset query would hand them out. */
function pages(...sizes: number[]) {
  let made = 0;
  const all = sizes.map((size) =>
    Array.from({ length: size }, (): VideoCandidate => {
      made++;
      return {
        id: `file-${made}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, made)).toISOString(),
      };
    }),
  );
  let call = 0;
  return jest.fn(async () => all[call++] ?? []);
}

describe('probeVideoMetadataBacklog', () => {
  it('only counts on a dry run, probing nothing', async () => {
    const probe = jest.fn();
    const result = await probeVideoMetadataBacklog({ dryRun: true, probe, count: async () => 7 });
    expect(result).toMatchObject({ scanned: 7, probed: 0, reachedEnd: true });
    expect(probe).not.toHaveBeenCalled();
  });

  it('probes every page to the end, counting what it could and could not describe', async () => {
    const list = pages(100, 3);
    const probe = jest.fn(async (id: string) => id !== 'file-2');
    const result = await probeVideoMetadataBacklog({ dryRun: false, list, probe });
    expect(result).toMatchObject({
      scanned: 103,
      probed: 102,
      undescribed: 1,
      failed: 0,
      reachedEnd: true,
    });
    expect(result.resumeAfterTime).toBe(new Date(Date.UTC(2026, 0, 1, 0, 0, 103)).toISOString());
  });

  it('counts a failed probe and goes on', async () => {
    const probe = jest.fn(async (id: string) => {
      if (id === 'file-1') throw new Error('timeout');
      return true;
    });
    const result = await probeVideoMetadataBacklog({ dryRun: false, list: pages(2), probe });
    expect(result).toMatchObject({ scanned: 2, probed: 1, failed: 1, reachedEnd: true });
  });

  it('stops after the page that crosses its time budget, with the time to resume from', async () => {
    let clock = 0;
    const result = await probeVideoMetadataBacklog({
      dryRun: false,
      list: pages(100, 100),
      probe: async () => true,
      maxSeconds: 1,
      now: () => (clock += 2000),
    });
    expect(result).toMatchObject({ scanned: 100, reachedEnd: false });
    expect(result.resumeAfterTime).toBe(new Date(Date.UTC(2026, 0, 1, 0, 0, 100)).toISOString());
  });

  it('keeps at most `concurrency` probes in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const probe = async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return true;
    };
    await probeVideoMetadataBacklog({ dryRun: false, list: pages(10), probe, concurrency: 2 });
    expect(peak).toBe(2);
  });

  it('refuses a bad resume time or concurrency', async () => {
    await expect(
      probeVideoMetadataBacklog({ dryRun: false, afterTime: 'yesterday' }),
    ).rejects.toThrow();
    await expect(probeVideoMetadataBacklog({ dryRun: false, concurrency: 50 })).rejects.toThrow();
  });
});
