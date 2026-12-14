import type { Request, Response } from 'express';
import { redirectToLowercaseUsername } from '../lowercaseRedirect';

function fakes(originalUrl: string) {
  const headers: Record<string, string> = {};
  const redirect = jest.fn();
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name.toLowerCase()] = value;
    },
    redirect,
  } as unknown as Response;
  return { req: { originalUrl } as Request, res, headers, redirect };
}

describe('redirectToLowercaseUsername', () => {
  it('answers 301 to the path the route builds, carrying the query string', () => {
    const { req, res, headers, redirect } = fakes('/ap/users/Bob?x=1&y=2');

    const redirected = redirectToLowercaseUsername(
      req,
      res,
      'Bob',
      (lowercase) => `/ap/users/${lowercase}`,
    );

    expect(redirected).toBe(true);
    expect(redirect).toHaveBeenCalledWith(301, '/ap/users/bob?x=1&y=2');
    expect(headers['cache-control']).toBe('public, max-age=86400');
  });

  it('does nothing for a username that is lowercase already', () => {
    const { req, res, redirect } = fakes('/ap/users/bob');

    expect(redirectToLowercaseUsername(req, res, 'bob', (l) => `/ap/users/${l}`)).toBe(false);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('only ever redirects to a path the route built, never to the request', () => {
    const { req, res, redirect } = fakes('/ap/users/EVIL?next=//evil.example');

    redirectToLowercaseUsername(req, res, 'EVIL', (l) => `/ap/users/${encodeURIComponent(l)}`);

    expect(String(redirect.mock.calls[0][1]).startsWith('/ap/users/evil')).toBe(true);
  });
});
