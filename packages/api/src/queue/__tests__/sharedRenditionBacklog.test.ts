/**
 * `sharedRenditionBacklog`: one exact backlog count a minute for the whole
 * worker fleet, never a missing datapoint.
 */
jest.mock('bullmq', () => {
  class MockWorker {
    static processor: Processor;
    static lastOptions: { concurrency?: number } | undefined;
    static failedHandler: WorkerEventHandler | undefined;
    constructor(_name: unknown, processor: Processor, options: { concurrency?: number }) {
      MockWorker.lastOptions = options;
      MockWorker.processor = processor;
    }
    on(event: string, handler: WorkerEventHandler): this {
      if (event === 'failed') MockWorker.failedHandler = handler;
      return this;
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
    waitUntilReady(): Promise<this> {
      return Promise.resolve(this);
    }
  }
  class MockQueue {
    static addCalls: AddCall[] = [];
    static dataCalls: JobData[] = [];
    static waiting = 0;
    static failAdd = false;
    static oldestTimestamp: number | undefined;
    on(): this {
      return this;
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
    waitUntilReady(): Promise<this> {
      return Promise.resolve(this);
    }
    add(_name: unknown, data: JobData, options: AddCall): Promise<void> {
      if (MockQueue.failAdd) return Promise.reject(new Error('OOM command not allowed'));
      MockQueue.addCalls.push(options);
      MockQueue.dataCalls.push(data);
      return Promise.resolve();
    }
    async addBulk(jobs: Array<{ name: string; data: JobData; opts: AddCall }>): Promise<void> {
      await Promise.all(jobs.map((job) => this.add(job.name, job.data, job.opts)));
    }
    async getJob(jobId: string) {
      const index = MockQueue.addCalls.findIndex((options) => options.jobId === jobId);
      return index < 0 ? undefined : { data: MockQueue.dataCalls[index] };
    }
    getJobCounts(): Promise<{ waiting: number }> {
      return Promise.resolve({ waiting: MockQueue.waiting });
    }
    getJobs(): Promise<Array<{ timestamp: number }>> {
      return Promise.resolve(
        MockQueue.oldestTimestamp === undefined ? [] : [{ timestamp: MockQueue.oldestTimestamp }],
      );
    }
  }
  return { Queue: MockQueue, Worker: MockWorker };
});

const mockObserveAssetJob = jest.fn();
jest.mock('../../services/workerActivity.service', () => ({
  observeAssetJob: (region: unknown) => mockObserveAssetJob(region),
}));

const mockGenerateVariants = jest.fn(() => Promise.resolve());

const mockRecord = jest.fn();
const mockDue: Array<{ fileId: string; requestedAt: Date }> = [];
const mockRelease = jest.fn();
const mockSettle = jest.fn();
const mockCount = jest.fn();
const mockOldest = jest.fn();
jest.mock('../../services/renditionRequests', () => ({
  recordRenditionRequest: (...args: unknown[]) => mockRecord(...args),
  releaseRenditionRequest: (...args: unknown[]) => mockRelease(...args),
  settleRenditionRequest: (...args: unknown[]) => mockSettle(...args),
  countRenditionRequests: () => mockCount(),
  oldestRenditionRequestAt: () => mockOldest(),
  claimDueRenditionRequests: (limit: number) =>
    Promise.resolve(mockDue.splice(0, Math.max(0, limit))),
  RENDITION_DISPATCH_ROUND: Array(32).fill('fresh'),
  adoptRenditionRequests: () => Promise.resolve(0),
}));

jest.mock('../../config/postgres', () => ({
  getDb: () => ({
    transaction: (fn: (tx: unknown) => unknown) => fn({ execute: async () => [{ locked: true }] }),
  }),
}));

jest.mock('../connection', () => ({
  getAssetVariantQueueConnectionOptions: () => ({}),
  getAssetVariantQueueUrl: () =>
    process.env.QUEUE_REDIS_URL ??
    (process.env.NODE_ENV !== 'production' ? process.env.REDIS_URL : undefined),
}));
jest.mock('../../services/s3ServiceSingleton', () => ({ s3Service: {} }));
jest.mock('../../services/variantService', () => ({
  VariantService: class {
    generateVariants = (...args: unknown[]) => mockGenerateVariants(...args);
  },
}));

import { sharedRenditionBacklog } from '../assetVariants.queue';

function memoryStore() {
  const values = new Map<string, string>();
  return {
    values,
    store: async () => ({
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: string, _options: { PX: number }) => {
        values.set(key, value);
        return 'OK';
      },
    }),
  };
}

describe('sharedRenditionBacklog', () => {
  it("lets the other workers publish the first worker's count for 50 s, then counts again", async () => {
    const { store } = memoryStore();
    let rows = 512_910;
    const count = jest.fn(async () => rows);
    let clock = 1_000_000;
    const now = () => clock;

    await expect(sharedRenditionBacklog(store, count, now)).resolves.toBe(512_910);
    rows = 512_911;
    clock += 49_000;
    await expect(sharedRenditionBacklog(store, count, now)).resolves.toBe(512_910);
    expect(count).toHaveBeenCalledTimes(1);

    clock += 1_000;
    await expect(sharedRenditionBacklog(store, count, now)).resolves.toBe(512_911);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('counts itself when Redis cannot be read or written, so the series never has a gap', async () => {
    const broken = async () => ({
      get: async () => {
        throw new Error('redis down');
      },
      set: async () => {
        throw new Error('redis down');
      },
    });
    const count = jest.fn(async () => 7);
    await expect(sharedRenditionBacklog(broken, count)).resolves.toBe(7);
    await expect(sharedRenditionBacklog(broken, count)).resolves.toBe(7);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('ignores a corrupt or future-dated shared value and counts', async () => {
    const { store, values } = memoryStore();
    const count = jest.fn(async () => 3);
    values.set('oxy:asset-variants:pending-rendition-requests', 'not json');
    await expect(sharedRenditionBacklog(store, count, () => 10_000)).resolves.toBe(3);
    values.set(
      'oxy:asset-variants:pending-rendition-requests',
      JSON.stringify({ n: 99, at: 20_000 }),
    );
    await expect(sharedRenditionBacklog(store, count, () => 10_000)).resolves.toBe(3);
    expect(count).toHaveBeenCalledTimes(2);
  });
});
