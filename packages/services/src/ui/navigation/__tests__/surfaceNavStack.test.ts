import { createSurfaceNavStack } from '../surfaceNavStack';
import {
  __resetSurfaceBackBridgeForTests,
  pushSurfaceBackHandler,
  __invokeTopSurfaceBackForTests,
} from '../surfaceBackBridge';

describe('createSurfaceNavStack', () => {
  it('starts with a single root frame', () => {
    const stack = createSurfaceNavStack('PrivacySettings', { foo: 1 });
    expect(stack.getTop().route).toBe('PrivacySettings');
    expect(stack.getTop().props).toEqual({ foo: 1 });
    expect(stack.canGoBack()).toBe(false);
  });

  it('navigate pushes frames and goBack pops them', () => {
    const stack = createSurfaceNavStack('PrivacySettings');
    stack.navigate('PrivacySettings', { userId: 'u1' });
    expect(stack.getTop().route).toBe('PrivacySettings');
    expect(stack.canGoBack()).toBe(true);
    expect(stack.goBack()).toBe(true);
    expect(stack.getTop().route).toBe('PrivacySettings');
    expect(stack.goBack()).toBe(false);
  });

  it('replace swaps the top frame without growing history', () => {
    const stack = createSurfaceNavStack('PrivacySettings');
    stack.navigate('PrivacySettings');
    stack.replace('PrivacySettings');
    expect(stack.getTop().route).toBe('PrivacySettings');
    expect(stack.goBack()).toBe(true);
    expect(stack.getTop().route).toBe('PrivacySettings');
  });

  it('tracks wizard steps on the current frame', () => {
    const stack = createSurfaceNavStack('PrivacySettings', { initialStep: 2 });
    expect(stack.getTop().step).toBe(2);
    expect(stack.canGoBack()).toBe(true);
    stack.setStep(1);
    expect(stack.getTop().step).toBe(1);
  });

  it('backs through wizard history before leaving a drilled-in route', () => {
    const stack = createSurfaceNavStack('AccountDialog');
    stack.navigate('PaymentGateway', { initialStep: 2 });
    expect(stack.goBack()).toBe(true);
    expect(stack.getTop()).toMatchObject({ route: 'PaymentGateway', step: 1 });
    expect(stack.goBack()).toBe(true);
    expect(stack.getTop()).toMatchObject({ route: 'PaymentGateway', step: 0 });
    expect(stack.goBack()).toBe(true);
    expect(stack.getTop().route).toBe('AccountDialog');
    expect(stack.canGoBack()).toBe(false);
    expect(stack.goBack()).toBe(false);
    expect(stack.getState().closing).toBe(false);
  });

  it('requestDismiss flips closing once', () => {
    const stack = createSurfaceNavStack('PrivacySettings');
    stack.requestDismiss('done');
    expect(stack.getState().closing).toBe(true);
    expect(stack.getState().closeResult).toBe('done');
    stack.requestDismiss('again');
    expect(stack.getState().closeResult).toBe('done');
  });

  describe('result-bearing sub-flow', () => {
    it('resolves with the descendant dismiss result and pops back to the caller frame', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const flow = stack.beginFlow('CreateAccount');
      expect(stack.getTop().route).toBe('CreateAccount');
      // Drill into a forward frame within the flow, then confirm.
      stack.navigate('AccountMembers', { accountId: 'a1' });
      stack.resolveFlowOrDismiss({ accountId: 'a1' });
      await expect(flow).resolves.toEqual({ accountId: 'a1' });
      // Popped back to the frame that started the flow — surface NOT dismissed.
      expect(stack.getTop().route).toBe('PrivacySettings');
      expect(stack.getState().closing).toBe(false);
    });

    it('resolves undefined when the flow entry frame is backed out of', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const flow = stack.beginFlow('CreateAccount');
      stack.navigate('AccountMembers');
      expect(stack.goBack()).toBe(true); // forward frame -> entry (still in flow)
      expect(stack.goBack()).toBe(true); // entry -> PrivacySettings (cancels flow)
      await expect(flow).resolves.toBeUndefined();
      expect(stack.getTop().route).toBe('PrivacySettings');
      expect(stack.getState().closing).toBe(false);
    });

    it('resolveFlowOrDismiss with NO active flow dismisses the surface (cold present)', () => {
      const stack = createSurfaceNavStack('CreateAccount');
      stack.resolveFlowOrDismiss({ created: true });
      expect(stack.getState().closing).toBe(true);
      expect(stack.getState().closeResult).toEqual({ created: true });
    });

    it('abandons a pending flow (undefined) when the surface is torn down', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const flow = stack.beginFlow('CreateAccount');
      stack.abandonActiveFlow();
      await expect(flow).resolves.toBeUndefined();
    });

    it('supports NESTED flows: the inner flow resolves first, then the outer one', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const outer = stack.beginFlow('CreateAccount');
      const inner = stack.beginFlow('Supervision');
      expect(stack.getTop().route).toBe('Supervision');
      stack.resolveFlowOrDismiss({ id: 'd1' });
      await expect(inner).resolves.toEqual({ id: 'd1' });
      expect(stack.getTop().route).toBe('CreateAccount');
      expect(stack.getState().closing).toBe(false);
      stack.navigate('AccountMembers');
      stack.resolveFlowOrDismiss({ accountId: 'a1' });
      await expect(outer).resolves.toEqual({ accountId: 'a1' });
      expect(stack.getTop().route).toBe('PrivacySettings');
    });

    it('backing out of a NESTED inner flow leaves the outer flow pending', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const outer = stack.beginFlow('CreateAccount');
      const inner = stack.beginFlow('Supervision');
      expect(stack.goBack()).toBe(true); // inner entry backed out -> cancels inner only
      await expect(inner).resolves.toBeUndefined();
      expect(stack.getTop().route).toBe('CreateAccount');
      let outerSettled = false;
      void outer.then(() => {
        outerSettled = true;
      });
      await Promise.resolve();
      expect(outerSettled).toBe(false);
    });

    it('tearing down the surface abandons ALL pending flows (undefined)', async () => {
      const stack = createSurfaceNavStack('PrivacySettings');
      const outer = stack.beginFlow('CreateAccount');
      const inner = stack.beginFlow('Supervision');
      stack.abandonActiveFlow();
      await expect(inner).resolves.toBeUndefined();
      await expect(outer).resolves.toBeUndefined();
    });
  });
});

describe('pushSurfaceBackHandler', () => {
  afterEach(() => {
    __resetSurfaceBackBridgeForTests();
  });

  it('delegates to the topmost handler', () => {
    const calls: string[] = [];
    pushSurfaceBackHandler(() => {
      calls.push('bottom');
      return true;
    });
    pushSurfaceBackHandler(() => {
      calls.push('top');
      return true;
    });

    expect(__invokeTopSurfaceBackForTests()).toBe(true);
    expect(calls).toEqual(['top']);
  });
});

it('reports forward and backward content transitions without changing root navigation', () => {
  const stack = createSurfaceNavStack('PrivacySettings');
  expect(stack.getState().direction).toBe('none');
  stack.navigate('PrivacySettings');
  expect(stack.getState().direction).toBe('forward');
  stack.goBack();
  expect(stack.getState().direction).toBe('backward');
  stack.setStep(2);
  expect(stack.getState().direction).toBe('forward');
  stack.setStep(1);
  expect(stack.getState().direction).toBe('backward');
});
