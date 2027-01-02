import { createContext, useContext } from 'react';

/**
 * The identity of the surface a screen is drawn in: one object for as long as
 * the surface is open, whatever remounts inside it. `null` outside a surface.
 *
 * Component state does not last that long. A surface is remounted when it
 * crosses the breakpoint, and when the app resets its tree because the account
 * changed (which takes the surface host down and up with the surface still
 * open). What a screen must not forget then is kept against this owner.
 */
export const SurfaceOwnerContext = createContext<object | null>(null);

export const useSurfaceOwner = (): object | null => useContext(SurfaceOwnerContext);
