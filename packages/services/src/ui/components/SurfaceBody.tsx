/**
 * The body of a surface whose screen draws its own header (the sign-in screens'
 * mark and large title), so that the dialog's bar holds only Back and Close.
 *
 * Bloom floats that bar over the scrolling content with a soft fade, which is
 * enough under a bar title but let a large heading show through behind the two
 * buttons. Here, on the web, the content ends at the bar: whatever scrolls above
 * its lower edge is clipped. Clipped and not covered, because the surface is a
 * translucent material that no painted cover can match.
 */

import type React from 'react';
import { type ComponentRef, useEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

/** Bloom's large-title gutter (`screen-margin`): the body lines up with a title. */
const SCREEN_MARGIN = 20;

/**
 * Clips `element` at the bar. Bloom starts the body right below the bar, so what
 * is under it is exactly what the surface has scrolled.
 */
function clipAtBar(element: HTMLElement): () => void {
  const onScroll = ({ target }: Event) => {
    if (!(target instanceof HTMLElement) || !target.contains(element)) return;
    const hidden = Math.max(0, target.scrollTop);
    // Only the top edge: focus rings and shadows still reach past the others.
    element.style.clipPath = hidden > 0 ? `inset(${hidden}px -100vw -100vh)` : '';
  };
  // `scroll` does not bubble, so the surface's scroller is heard on the way down.
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    element.style.clipPath = '';
  };
}

export const SurfaceBody: React.FC<{
  children: React.ReactNode;
  /** The bar has a title, whose large form scrolls above this body. */
  titled?: boolean;
}> = ({ children, titled = false }) => {
  const ref = useRef<ComponentRef<typeof View>>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || titled) return undefined;
    // react-native-web's host node is the DOM element itself.
    const element = ref.current as unknown as HTMLElement | null;
    return element ? clipAtBar(element) : undefined;
  }, [titled]);

  return (
    <View ref={ref} style={styles.body} testID="surface-body">
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  // In the Dialog's nav-header mode the surface adds no content padding of its
  // own: the large title and each screen own theirs.
  body: { paddingTop: 4, paddingBottom: 20, paddingHorizontal: SCREEN_MARGIN },
});
