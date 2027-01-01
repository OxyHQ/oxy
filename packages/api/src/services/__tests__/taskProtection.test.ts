import { setTaskProtection, TASK_PROTECTION_MINUTES } from '../taskProtection';

type Request = NonNullable<Parameters<typeof setTaskProtection>[1]>;

const reply = (body: unknown, ok = true) =>
  jest.fn(async () => ({ ok, json: async () => body }) as unknown as Response) as jest.Mock &
    Request;

describe('setTaskProtection', () => {
  const saved = process.env.ECS_AGENT_URI;
  afterEach(() => {
    if (saved === undefined) delete process.env.ECS_AGENT_URI;
    else process.env.ECS_AGENT_URI = saved;
  });

  it('asks for the longest protection ECS allows: a deployment makes ECS refuse to renew one', () => {
    // 2,880 minutes (48 hours) is the limit of the task-protection endpoint.
    expect(TASK_PROTECTION_MINUTES).toBe(2_880);
  });

  it('is a no-op outside ECS, and says the task is in the state asked for', async () => {
    delete process.env.ECS_AGENT_URI;
    const request = reply({});
    await expect(setTaskProtection(true, request)).resolves.toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it('protects for the whole window and reports it held', async () => {
    process.env.ECS_AGENT_URI = 'http://169.254.170.2/api/x';
    const request = reply({ protection: { ProtectionEnabled: true } });
    await expect(setTaskProtection(true, request)).resolves.toBe(true);
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://169.254.170.2/api/x/task-protection/v1/state');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({
      ProtectionEnabled: true,
      ExpiresInMinutes: TASK_PROTECTION_MINUTES,
    });
  });

  it('releases it with no expiry', async () => {
    process.env.ECS_AGENT_URI = 'http://169.254.170.2/api/x';
    const request = reply({});
    await expect(setTaskProtection(false, request)).resolves.toBe(true);
    const [, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ ProtectionEnabled: false });
  });

  it('says false when ECS refuses (DEPLOYMENT_BLOCKED), so the caller asks again', async () => {
    process.env.ECS_AGENT_URI = 'http://169.254.170.2/api/x';
    const refused = reply({ failure: { Reason: 'DEPLOYMENT_BLOCKED', Arn: 'arn:task' } });
    await expect(setTaskProtection(true, refused)).resolves.toBe(false);
    const failed = reply({ error: { Code: 'X' } }, false);
    await expect(setTaskProtection(true, failed)).resolves.toBe(false);
  });

  it('says false when the agent cannot be reached or answers nothing readable', async () => {
    process.env.ECS_AGENT_URI = 'http://169.254.170.2/api/x';
    const down = jest.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as Request;
    await expect(setTaskProtection(true, down)).resolves.toBe(false);
  });
});
