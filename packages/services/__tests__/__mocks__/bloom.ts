/**
 * Lightweight stub for `@oxy.so/bloom` and its subpath exports.
 *
 * Only the symbols actually touched by code under test in the services
 * package are stubbed. Tests that need to assert on toast invocations
 * can spy on the exported `toast` object directly.
 */

import {
  createContext,
  createElement,
  Fragment,
  useContext,
  useState,
  type ReactNode,
  type Ref,
} from 'react';

type ToastFn = (message: string, options?: Record<string, unknown>) => void;

/**
 * Minimal `@oxy.so/bloom/button` + `@oxy.so/bloom/loading` stubs. All bloom
 * subpaths map to this single file (see `jest.config.js` moduleNameMapper), so
 * components under test that render `<Button>` / `<Loading>` resolve here. The
 * Button forwards `children` (so queries by label work), `onPress` (mapped to
 * `onClick`), `disabled` (a disabled jsdom `<button>` never fires click — so a
 * `disabled` Button is un-pressable in tests), and `testID` (as `data-testid`);
 * other RN-only props are dropped so they do not leak onto the DOM node.
 */
const ButtonBase = ({
  children,
  trailing,
  accessibilityLabel,
  style,
  onPress,
  disabled,
  loading,
  accessibilityRole,
  'aria-expanded': expanded,
  testID,
}: {
  children?: ReactNode;
  trailing?: ReactNode;
  accessibilityLabel?: string;
  style?: unknown;
  onPress?: () => void;
  disabled?: boolean;
  testID?: string;
} & Record<string, unknown>) =>
  createElement(
    'button',
    {
      type: 'button',
      onClick: onPress,
      disabled: disabled || loading,
      'aria-busy': loading || undefined,
      role: accessibilityRole,
      'aria-expanded': expanded,
      'data-testid': testID,
      'aria-label': accessibilityLabel,
      style: Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style,
    },
    children,
    trailing,
  );

export const Button = ButtonBase;

export const EmptyState = ({
  title,
  description,
  action,
  footer,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: { label: string; onPress: () => void };
  footer?: ReactNode;
}) =>
  createElement(
    'div',
    null,
    title,
    description,
    action ? createElement(Button, { onPress: action.onPress }, action.label) : null,
    footer,
  );

export const HeaderActions = ({
  actions,
}: {
  actions: ReadonlyArray<{ id: string; label: string; disabled?: boolean; onPress: () => void }>;
}) =>
  createElement(
    'div',
    { role: 'group' },
    actions.map((action) =>
      createElement(Button, {
        key: action.id,
        accessibilityLabel: action.label,
        disabled: action.disabled,
        onPress: action.onPress,
      }),
    ),
  );

// Shared follow visual: business tests observe binding, Bloom tests own animation.
export const FollowButton = ({
  following,
  onFollowChange,
  label = 'Follow',
  followingLabel = 'Following',
  disabled,
  loading,
}: {
  following: boolean;
  onFollowChange: (next: boolean) => void;
  label?: string;
  followingLabel?: string;
  disabled?: boolean;
  loading?: boolean;
} & Record<string, unknown>) =>
  createElement(
    'button',
    {
      type: 'button',
      disabled: disabled || loading,
      'aria-label': label,
      'aria-pressed': following,
      'aria-busy': loading || undefined,
      onClick: () => onFollowChange(!following),
    },
    loading ? null : following ? followingLabel : label,
  );

export const Loading = () => createElement('span', null, 'loading');
/** `@oxy.so/bloom/loading` `SpinnerIcon`: an unnamed glyph. */
export const SpinnerIcon = () =>
  createElement('span', { 'data-testid': 'spinner-icon', 'aria-hidden': 'true' });

/**
 * `@oxy.so/bloom/locale`: the real context semantics (nearest provider, a
 * `locale` prop wins), so the provider's bridge can be asserted.
 */
const LocaleContext = createContext<string | undefined>(undefined);
export const LocaleProvider = ({ locale, children }: { locale?: string; children?: ReactNode }) =>
  createElement(LocaleContext.Provider, { value: locale }, children);
export const useBloomLocale = (locale?: string): string | undefined => {
  const inherited = useContext(LocaleContext);
  return locale ?? inherited;
};

/** `@oxy.so/bloom/code` `Code`: inline monospace text, a real `<code>` as on web. */
export const Code = ({
  children,
  testID,
}: { children?: ReactNode; testID?: string } & Record<string, unknown>) =>
  createElement('code', { 'data-testid': testID }, children);

/** `@oxy.so/bloom/code` `CodeBlock`: the code as text, plus its copy button. */
export const CodeBlock = ({
  code,
  onCopy,
  labels,
  testID,
}: {
  code: string;
  onCopy?: (code: string) => void | Promise<void>;
  labels?: { copy?: string; copied?: string };
  testID?: string;
} & Record<string, unknown>) =>
  createElement(
    'div',
    { 'data-testid': testID },
    createElement('pre', null, code),
    createElement(
      'button',
      {
        type: 'button',
        'aria-label': labels?.copy ?? 'Copy code',
        'data-testid': testID ? `${testID}-copy` : undefined,
        onClick: () => {
          void Promise.resolve(onCopy?.(code)).catch(() => undefined);
        },
      },
      labels?.copy ?? 'Copy code',
    ),
  );

/**
 * `@oxy.so/bloom/select`: a native `<select>`, named by its content's label. The
 * empty option is the trigger with nothing chosen.
 */
const SelectValueContext = createContext<{
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
}>({});
export const Select = ({
  value,
  onValueChange,
  disabled,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  children?: ReactNode;
}) =>
  createElement(
    SelectValueContext.Provider,
    { value: { value, onValueChange, disabled } },
    children,
  );
export const SelectTrigger = () => null;
export const SelectValue = () => null;
export const SelectIcon = () => null;
export const SelectItem = () => null;
export const SelectItemIndicator = () => null;
export const SelectItemText = () => null;
export const SelectContent = ({
  label,
  items,
}: {
  label?: string;
  items: ReadonlyArray<{ value: string; label: string }>;
} & Record<string, unknown>) => {
  const { value, onValueChange, disabled } = useContext(SelectValueContext);
  return createElement(
    'select',
    {
      'aria-label': label,
      value: value ?? '',
      disabled,
      onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value),
    },
    createElement('option', { value: '' }),
    ...items.map((item) =>
      createElement('option', { key: item.value, value: item.value }, item.label),
    ),
  );
};

/** `@oxy.so/bloom/wizard` `WizardProgress`: the count line, named like the real bar. */
export const WizardProgress = ({
  steps,
  current,
  formatStepCount,
  testID,
}: {
  steps: ReadonlyArray<{ title: string }>;
  current: number;
  formatStepCount?: (position: number, total: number) => string;
  testID?: string;
} & Record<string, unknown>) => {
  const count = formatStepCount
    ? formatStepCount(current + 1, steps.length)
    : `Step ${current + 1} of ${steps.length}`;
  return createElement(
    'div',
    {
      role: 'progressbar',
      'aria-label': `${count}, ${steps[current]?.title ?? ''}`,
      'data-testid': testID,
    },
    count,
  );
};

/**
 * `@oxy.so/bloom/social-button` stubs. Mirrors the parts `OxySignInButton`
 * relies on: the label (`children`, hidden when `iconOnly`), the accessible
 * name, press, and `disabled`.
 */
const SOCIAL_ACTION_PHRASE = {
  continue: 'Continue with',
  signIn: 'Sign in with',
  signUp: 'Sign up with',
} as const;

export const socialButtonLabel = (
  brandLabel: string,
  action: keyof typeof SOCIAL_ACTION_PHRASE = 'continue',
): string => `${SOCIAL_ACTION_PHRASE[action]} ${brandLabel}`;

export const SocialButton = ({
  children,
  onPress,
  disabled,
  iconOnly,
  accessibilityLabel,
  testID,
}: {
  children?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  iconOnly?: boolean;
  accessibilityLabel?: string;
  testID?: string;
} & Record<string, unknown>) =>
  createElement(
    'button',
    {
      type: 'button',
      onClick: onPress,
      disabled,
      'aria-label': accessibilityLabel,
      'data-testid': testID,
    },
    iconOnly ? null : children,
  );

/**
 * `@oxy.so/bloom/accordion` stubs — Bloom's CONTROLLED disclosure, which replaced
 * the deleted `Collapsible` in 1.0.0. Mirrors the behaviour the auth chooser's
 * "Having trouble?" affordance depends on: the trigger is always rendered, and
 * the CONTENT is mounted only while its item is open (so a test can assert an
 * alternative is genuinely absent until disclosed).
 *
 * Open state is read from the parent's `value` and written through
 * `onValueChange`, exactly like the real component — a stub holding its own
 * state would pass even if a caller forgot to wire the controlled pair.
 */
const AccordionCtx = createContext<{
  value: string | string[] | undefined;
  onValueChange: (next: string | string[] | undefined) => void;
} | null>(null);
const AccordionItemCtx = createContext<string | null>(null);

const isItemOpen = (value: string | string[] | undefined, item: string): boolean =>
  Array.isArray(value) ? value.includes(item) : value === item;

export const Accordion = ({
  value,
  onValueChange,
  children,
  testID,
}: {
  value?: string | string[];
  onValueChange?: (next: string | string[] | undefined) => void;
  children?: ReactNode;
  testID?: string;
} & Record<string, unknown>) =>
  createElement(
    AccordionCtx.Provider,
    { value: { value, onValueChange: onValueChange ?? (() => {}) } },
    createElement('div', { 'data-testid': testID }, children),
  );

export const AccordionItem = ({
  value,
  children,
}: { value: string; children?: ReactNode } & Record<string, unknown>) =>
  createElement(AccordionItemCtx.Provider, { value }, createElement('div', null, children));

export const AccordionTrigger = ({
  children,
}: { children?: ReactNode } & Record<string, unknown>) => {
  const ctx = useContext(AccordionCtx);
  const item = useContext(AccordionItemCtx);
  return createElement(
    'button',
    {
      type: 'button',
      onClick: () => {
        if (!ctx || item === null) return;
        ctx.onValueChange(isItemOpen(ctx.value, item) ? undefined : item);
      },
    },
    children,
  );
};

export const AccordionContent = ({
  children,
}: { children?: ReactNode } & Record<string, unknown>) => {
  const ctx = useContext(AccordionCtx);
  const item = useContext(AccordionItemCtx);
  if (!ctx || item === null || !isItemOpen(ctx.value, item)) return null;
  return createElement(Fragment, null, children);
};

/**
 * `@oxy.so/bloom/dropdown-menu` stubs — the family that replaced the deleted
 * `./menu`. `asChild` renders the single child AS the trigger, so a test still
 * queries the caller's own Button; the content mounts only while open.
 */
const DropdownMenuCtx = createContext<{ open: boolean; setOpen: (next: boolean) => void } | null>(
  null,
);

export const DropdownMenu = ({ children }: { children?: ReactNode } & Record<string, unknown>) => {
  const [open, setOpen] = useState(false);
  return createElement(DropdownMenuCtx.Provider, { value: { open, setOpen } }, children);
};

export const DropdownMenuTrigger = ({
  children,
  disabled,
}: { children?: ReactNode; disabled?: boolean } & Record<string, unknown>) => {
  const ctx = useContext(DropdownMenuCtx);
  return createElement(
    'button',
    { type: 'button', disabled, onClick: () => ctx?.setOpen(!ctx.open) },
    children,
  );
};

export const DropdownMenuContent = ({
  children,
}: { children?: ReactNode } & Record<string, unknown>) => {
  const ctx = useContext(DropdownMenuCtx);
  return ctx?.open ? createElement('div', null, children) : null;
};

export const DropdownMenuItem = ({
  children,
  onPress,
  disabled,
}: { children?: ReactNode; onPress?: () => void; disabled?: boolean } & Record<string, unknown>) =>
  createElement('button', { type: 'button', disabled, onClick: () => onPress?.() }, children);

/**
 * Minimal stubs for the Bloom primitives the account switchers render
 * (`@oxy.so/bloom/avatar`, `@oxy.so/bloom/typography`, `@oxy.so/bloom/divider`, and
 * the root `Dialog` / `useDialogControl`). All bloom subpaths map to this file,
 * so a component under test resolves these names here. `Avatar` renders no text
 * so it never collides with `getByText(displayName)` queries.
 */
/** `@oxy.so/bloom/avatar`: draws its `verifiedIcon` slot when `verified`, as the real one does. */
export const Avatar = ({
  verified,
  verifiedIcon,
}: { verified?: boolean; verifiedIcon?: ReactNode } & Record<string, unknown>) =>
  createElement('span', { 'aria-hidden': 'true' }, verified ? verifiedIcon : null);

/**
 * `@oxy.so/bloom/avatar-group` stub — the account-menu facepile. The real group
 * renders overlapping avatars plus a `+N` overflow chip; here we only need a
 * queryable node per rendered member so a component under test can assert how
 * many it previews and what the overflow says.
 */
export const AvatarGroup = ({
  items,
  max = 5,
  testID,
}: {
  items?: Array<{ id?: string; displayName?: string }>;
  max?: number;
  testID?: string;
} & Record<string, unknown>) => {
  const list = items ?? [];
  const shown = list.slice(0, max);
  const overflow = list.length - shown.length;
  return createElement(
    'span',
    { 'data-testid': testID, 'aria-hidden': 'true' },
    shown.map((item, index) =>
      createElement('span', { key: item.id ?? index, 'data-facepile': item.displayName }),
    ),
    overflow > 0 ? createElement('span', { key: 'overflow' }, `+${overflow}`) : null,
  );
};

export const Text = ({
  children,
  testID,
  accessibilityRole,
  ref,
  tabIndex,
}: {
  children?: ReactNode;
  testID?: string;
  accessibilityRole?: string;
  ref?: Ref<HTMLSpanElement>;
  tabIndex?: number;
} & Record<string, unknown>) =>
  // Only `alert` is carried: an error line is found by its role. `ref` and the
  // web's `tabIndex` reach the host, as Bloom's own `Text` hands them on.
  createElement(
    'span',
    {
      'data-testid': testID,
      role: accessibilityRole === 'alert' ? 'alert' : undefined,
      ref,
      tabIndex,
    },
    children,
  );

export const Divider = ({ children }: { children?: ReactNode }) =>
  createElement('div', { role: 'separator' }, children);

/**
 * `@oxy.so/bloom/theme` per-account color-scope stubs used by `OxyAccountDialog`.
 *
 * The real `BloomColorScope` merges scoped CSS vars, which jsdom cannot show —
 * so the stub surfaces the preset it was handed as `data-color-preset`, the one
 * observable that says WHICH account's colour a row was scoped to. Style props
 * are unreachable here (the `react-native` stub drops `style` entirely), so this
 * attribute is the only way a per-row accent can be asserted at all.
 *
 * The registry carries the real preset NAMES and stand-in hexes. It was empty,
 * which made `toPreset` narrow everything to `undefined` and `resolveAccentHex`
 * answer the theme fallback for every account — so a suite could not have told
 * per-account theming from none, in either direction. The hex VALUES are not
 * Bloom's and nothing should assert them; all that matters is that a name
 * resolves and two names resolve differently.
 */
export const BloomColorScope = ({
  children,
  colorPreset,
}: {
  children?: ReactNode;
  colorPreset?: string;
}) => createElement('div', { 'data-color-preset': colorPreset }, children);

export const APP_COLOR_NAMES: readonly string[] = [
  'teal',
  'blue',
  'green',
  'amber',
  'yellow',
  'red',
  'purple',
  'pink',
  'sky',
  'orange',
  'mint',
  'oxy',
  'faircoin',
];

export const APP_COLOR_PRESETS: Record<string, { hex: string }> = Object.fromEntries(
  APP_COLOR_NAMES.map((name, index) => [name, { hex: `#0000${(index + 16).toString(16)}` }]),
);

/**
 * `@oxy.so/bloom/dialog` `<Dialog>` stub. The real component renders its own
 * portal/backdrop chrome; here we only need the controlled `open` gate and the
 * `children` so a component under test (e.g. `OxyAccountDialog`) can be queried
 * for its content. Extra props (`placement`, `onClose`, `dismissOnBackdrop`, …)
 * are ignored.
 */
export const Dialog = ({
  open,
  children,
}: { open?: boolean; children?: ReactNode } & Record<string, unknown>) =>
  open === false ? null : createElement(Fragment, null, children);

export const useDialogControl = (): {
  open: () => void;
  close: () => void;
  isOpen: boolean;
} => ({
  open: jest.fn(),
  close: jest.fn(),
  isOpen: false,
});

export const toast: {
  (message: string, options?: Record<string, unknown>): void;
  success: ToastFn;
  error: ToastFn;
  info: ToastFn;
  warning: ToastFn;
  promise: ToastFn;
  dismiss: () => void;
} = Object.assign(jest.fn() as unknown as ToastFn, {
  success: jest.fn() as ToastFn,
  error: jest.fn() as ToastFn,
  info: jest.fn() as ToastFn,
  warning: jest.fn() as ToastFn,
  promise: jest.fn() as ToastFn,
  dismiss: jest.fn(),
});

/**
 * Stub for `@oxy.so/bloom/theme`'s `useTheme`. Components under test
 * (`FollowButton`, etc.) only read `colors.*`; return the canonical key set so
 * any themed component renders without dragging in the real theme provider.
 */
export const useTheme = (): { isDark: boolean; colors: Record<string, string> } => ({
  isDark: false,
  colors: {
    primary: '#5e3bff',
    primaryForeground: '#ffffff',
    secondary: '#eeeeee',
    background: '#ffffff',
    backgroundSecondary: '#f5f5f5',
    backgroundTertiary: '#efefef',
    inputBackground: '#f5f5f5',
    text: '#000000',
    textSecondary: '#666666',
    card: '#ffffff',
    border: '#e0e0e0',
    icon: '#666666',
    success: '#22c55e',
    error: '#ef4444',
    warning: '#f59e0b',
    info: '#3b82f6',
  },
});

/**
 * `@oxy.so/bloom/theme`'s colour tokens: each token as its CSS variable (`var(--primary)`), as
 * the web reads them, so a component's `createTokenStyles` sheet builds without a provider.
 */
const colorTokens: Readonly<Record<string, string>> = new Proxy(
  {},
  { get: (_target, name) => `var(--${String(name)})` },
);
export const useColorTokens = (): Readonly<Record<string, string>> => colorTokens;
export function createTokenStyles<T>(
  build: (tokens: Readonly<Record<string, string>>) => T,
): () => T {
  const sheet = build(colorTokens);
  return () => sheet;
}

/** `@oxy.so/bloom/hooks`'s window breakpoint: the jsdom window is narrower than `sm`. */
export const useWindowBreakpoint = (): 'base' => 'base';

/** Generic passthrough for Bloom layout primitives not asserted in unit tests. */
const passthrough =
  (tag: string) =>
  ({ children, testID }: { children?: ReactNode; testID?: string } & Record<string, unknown>) =>
    createElement(tag, { 'data-testid': testID }, children);

/**
 * Renders an empty marker node rather than `null` so a test can COUNT the
 * outlets in a rendered tree. Both Bloom outlets read a module-level store, so
 * two of either would render every toast / every surface twice — the marker is
 * what lets `oxyProviderComposition.test.tsx` assert exactly one.
 */
export const ToastOutlet = () => createElement('div', { 'data-testid': 'bloom-toast-outlet' });

/**
 * `@oxy.so/bloom/surfaces` stubs. The real stack renders each presented surface as
 * a stacked `<Dialog>`; here we only need the module surface so the SDK's
 * `navigation/surfaces.ts` + `OxyProvider` resolve. `present` returns a
 * never-settling promise (unit tests do not await surface dismissals) and
 * `SurfaceHost` renders only a countable marker. The SDK's own surface behaviour
 * is covered by the browser-verification harness, not jsdom.
 */
export const SurfaceHost = () => createElement('div', { 'data-testid': 'bloom-surface-host' });

// Mirrors the real provider, which renders `[children, <SurfaceHost/>]`.
export const SurfaceProvider = ({ children }: { children?: ReactNode }) =>
  createElement(Fragment, null, children, createElement(SurfaceHost));

export const useSurface = (): {
  dismiss: (result?: unknown) => void;
  present: () => Promise<unknown>;
} => ({
  dismiss: () => {},
  present: () => new Promise<unknown>(() => {}),
});

// `jest.fn()`s rather than plain stubs: screens drive `confirm`/`prompt`
// outcomes per test (a confirmed vs. declined destructive action) and assert the
// options they were called with.
export const surfaces = {
  present: jest.fn(() => new Promise<unknown>(() => {})),
  dismiss: jest.fn(),
  dismissById: jest.fn(),
  dismissToRoot: jest.fn(),
  dismissAll: jest.fn(),
  confirm: jest.fn(() => Promise.resolve(false)),
  prompt: jest.fn(() => Promise.resolve(null)),
};

export const present = surfaces.present;
export const dismiss = surfaces.dismiss;
export const dismissById = surfaces.dismissById;
export const dismissToRoot = surfaces.dismissToRoot;
export const dismissAll = surfaces.dismissAll;
export const confirm = surfaces.confirm;
export const prompt = surfaces.prompt;

export const PressableScale = Button;

/**
 * `@oxy.so/bloom/grouped-section` stubs. The real `GroupedSectionItem` renders a
 * Pressable (→ button role) carrying `title`/`description`/`value` as text, an
 * `icon` + `rightElement`, and an `accessibilityLabel` — the account switcher
 * queries rows by their display name (`getByText` / `getByRole('button', …)`)
 * and taps them, so the stub must forward those props rather than swallow them.
 * A `disabled` item renders a disabled `<button>` (un-clickable in jsdom).
 */
export const GroupedSection = ({
  title,
  children,
  testID,
}: { title?: string; children?: ReactNode; testID?: string } & Record<string, unknown>) =>
  createElement(
    'div',
    { 'data-testid': testID },
    title ? createElement('span', { key: 'group-title' }, title) : null,
    children,
  );

export const GroupedSectionItem = ({
  icon,
  title,
  description,
  value,
  rightElement,
  onPress,
  disabled,
  accessibilityLabel,
  accessibilityState,
  expanded,
  testID,
}: {
  icon?: ReactNode;
  title?: string;
  description?: string;
  value?: string;
  rightElement?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityState?: {
    selected?: boolean;
    busy?: boolean;
    expanded?: boolean;
    disabled?: boolean;
  };
  expanded?: boolean;
  testID?: string;
} & Record<string, unknown>) => {
  const body = [
    icon ? createElement(Fragment, { key: 'icon' }, icon) : null,
    createElement('span', { key: 'title' }, title),
    description ? createElement('span', { key: 'desc' }, description) : null,
    value ? createElement('span', { key: 'value' }, value) : null,
    rightElement ? createElement(Fragment, { key: 'right' }, rightElement) : null,
  ];
  const label = accessibilityLabel ?? title;
  if (onPress) {
    return createElement(
      'button',
      {
        type: 'button',
        'aria-label': label,
        'aria-expanded': accessibilityState?.expanded ?? expanded,
        'aria-selected': accessibilityState?.selected,
        'aria-busy': accessibilityState?.busy,
        onClick: onPress,
        disabled: disabled || accessibilityState?.disabled,
        'data-testid': testID,
      },
      body,
    );
  }
  return createElement('div', { 'aria-label': label, 'data-testid': testID }, body);
};

/**
 * `@oxy.so/bloom/composition-bar` stub. The real bar renders one sized block per
 * category; here we only need a queryable node per category so a component under
 * test (the account menu's storage meter) can assert its segments.
 */
export const CompositionBar = ({
  categories,
  testID,
}: {
  categories?: Array<{ key: string; name: string; amount: number; color: string }>;
  testID?: string;
} & Record<string, unknown>) =>
  createElement(
    'div',
    { 'data-testid': testID },
    (categories ?? [])
      .filter((category) => category.amount > 0)
      .map((category) =>
        createElement('span', {
          key: category.key,
          'data-segment': category.key,
          'data-amount': category.amount,
        }),
      ),
  );

/** `@oxy.so/bloom/grouped-section` hairline between rows. */
export const GroupedSectionDivider = () => createElement('hr', { 'aria-hidden': 'true' });

export const Switch = ({
  checked,
  onCheckedChange,
  testID,
}: {
  checked?: boolean;
  onCheckedChange?: (next: boolean) => void;
  testID?: string;
} & Record<string, unknown>) =>
  createElement('input', {
    type: 'checkbox',
    role: 'switch',
    checked: checked,
    onChange: () => onCheckedChange?.(!checked),
    'data-testid': testID,
  });

export const TextField = passthrough('div');
/** A real `<input>`: typing reaches `onValueChange`, Enter reaches `onSubmitEditing`. */
export const TextFieldInput = ({
  value,
  onValueChange,
  onChangeText,
  onSubmitEditing,
  placeholder,
  testID,
  label,
  secureTextEntry,
  revealable,
}: {
  value?: string;
  onValueChange?: (next: string) => void;
  onChangeText?: (next: string) => void;
  onSubmitEditing?: () => void;
  placeholder?: string | null;
  testID?: string;
  label?: string;
  secureTextEntry?: boolean;
  revealable?: boolean;
} & Record<string, unknown>) =>
  createElement('input', {
    // A secure input is a password input; `revealable` (Bloom's eye button)
    // is surfaced so a screen can be asserted to offer it.
    type: secureTextEntry ? 'password' : 'text',
    'data-revealable': revealable ? 'true' : undefined,
    value: value ?? '',
    placeholder: placeholder ?? undefined,
    'aria-label': label,
    'data-testid': testID,
    onChange: (event: { target: { value: string } }) =>
      (onValueChange ?? onChangeText)?.(event.target.value),
    onKeyDown: (event: { key: string }) => {
      if (event.key === 'Enter') onSubmitEditing?.();
    },
  });
export const TextFieldLabel = passthrough('label');
export const TextFieldHint = ({ children }: { children?: ReactNode }) =>
  createElement('p', { role: 'alert' }, children);

/**
 * `@oxy.so/bloom/field`: the label, the control, then the error (an `alert`)
 * or the description. `multiple` fields are a labelled group.
 */
export const Field = ({
  label,
  description,
  error,
  children,
}: {
  label?: ReactNode;
  description?: ReactNode;
  error?: string | null;
  children?: ReactNode;
} & Record<string, unknown>) =>
  createElement(
    'div',
    { role: 'group', 'aria-label': typeof label === 'string' ? label : undefined },
    label ? createElement('label', null, label) : null,
    children,
    error
      ? createElement('p', { role: 'alert' }, error)
      : description
        ? createElement('p', null, description)
        : null,
  );

/**
 * `@oxy.so/bloom/input-otp`: ONE `<input>` standing for the boxes. A change is
 * cleaned the way the real one cleans it — digits only, or (`alphanumeric`)
 * upper-cased `A`–`Z`/`0`–`9` — and cut to `length`; `onComplete` fires once
 * every box is filled. `data-length` / `data-type` let a test see the mode.
 */
export const InputOtp = ({
  length = 6,
  type = 'numeric',
  value,
  onChange,
  onComplete,
  disabled,
  groupEvery,
  testID,
}: {
  length?: number;
  type?: 'numeric' | 'alphanumeric';
  value?: string;
  onChange?: (next: string) => void;
  onComplete?: (next: string) => void;
  disabled?: boolean;
  groupEvery?: number;
  testID?: string;
} & Record<string, unknown>) =>
  createElement('input', {
    value: value ?? '',
    disabled,
    'data-testid': testID,
    'data-length': length,
    'data-type': type,
    'data-group-every': groupEvery,
    onChange: (event: { target: { value: string } }) => {
      const raw = event.target.value;
      const cleaned = (
        type === 'alphanumeric'
          ? raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
          : raw.replace(/\D/g, '')
      ).slice(0, length);
      onChange?.(cleaned);
      if (cleaned.length === length) onComplete?.(cleaned);
    },
  });

/** `@oxy.so/bloom/auth-card`'s carousel: a marker, so a test can see the split card's artwork. */
export const AuthMediaCarousel = () =>
  createElement('div', { 'data-testid': 'auth-media-carousel' });

export const H1 = Text;
export const H4 = Text;
export const H5 = Text;
export const H6 = Text;

export const Chip = passthrough('span');
export const SearchInput = passthrough('input');
export const IconCircle = passthrough('span');
export const BenefitList = passthrough('div');
export const BenefitRow = passthrough('div');
export const SegmentedControl = passthrough('div');
export const SegmentedControlItem = passthrough('button');

/**
 * `@oxy.so/bloom/admonition` stubs — the compound inline-notice primitives. The
 * text must stay queryable (a denied-permission notice is asserted by its copy)
 * and `AdmonitionButton` must stay pressable, so both forward their props
 * instead of rendering opaque nodes.
 */
export const AdmonitionRoot = passthrough('div');
export const AdmonitionRow = passthrough('div');
export const AdmonitionContent = passthrough('div');
export const AdmonitionIcon = () => createElement('span', { 'aria-hidden': 'true' });
export const AdmonitionText = ({ children }: { children?: ReactNode }) =>
  createElement('span', null, children);
export const AdmonitionButton = Button;
// `type` is surfaced as `data-admonition-type` so a test can assert which
// notice tone a screen chose (an error rendered as Bloom's error admonition).
export const Admonition = ({ children, type }: { children?: ReactNode; type?: string }) =>
  createElement(
    'div',
    { role: 'note', 'data-admonition-type': type ?? 'info' },
    createElement('span', null, children),
  );

export default toast;

export const Circle = () => createElement('span', { 'data-testid': 'skeleton-circle' });

export function RiKey2Line() {
  return createElement('svg', { 'data-icon': 'key' });
}
export function RiShieldLine() {
  return createElement('svg', { 'data-icon': 'shield' });
}
export function RiQrCodeLine() {
  return createElement('svg', { 'data-icon': 'qr' });
}
export function RiArrowLeftLine() {
  return createElement('svg', { 'data-icon': 'arrow-left' });
}
export function RiUserAddLine() {
  return createElement('svg', { 'data-icon': 'user-add' });
}
export function RiArrowRightSLine() {
  return createElement('svg', { 'data-icon': 'arrow-right' });
}
export function RiCheckLine() {
  return createElement('svg', { 'data-icon': 'check' });
}
export function RiLoader4Line() {
  return createElement('svg', { 'data-icon': 'loader' });
}
export function RiCheckboxCircleLine() {
  return createElement('svg', { 'data-icon': 'checkbox-circle' });
}
export function RiRefreshLine() {
  return createElement('svg', { 'data-icon': 'refresh' });
}
export function RiLoginBoxLine() {
  return createElement('svg', { 'data-testid': 'login-icon' });
}
export function RiMoreLine() {
  return createElement('svg', { 'data-testid': 'more-icon' });
}

export const GroupedSectionCollapse = ({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) => (open ? createElement('div', null, children) : null);

export const GroupedSectionIcon = ({
  children,
  iconSize = 16,
}: {
  children: ReactNode | ((props: { color: string; size: number }) => ReactNode);
  iconSize?: number;
}) =>
  createElement(
    'span',
    null,
    typeof children === 'function' ? children({ color: '#3457a8', size: iconSize }) : children,
  );

export const UsageCard = ({
  title,
  usage,
  formatValue = String,
  fallback,
  footer,
}: {
  title?: string;
  usage?: { max: number; segments: { label: string; value: number }[] };
  formatValue?: (value: number) => string;
  fallback?: ReactNode;
  footer?: ReactNode;
}) =>
  createElement(
    'div',
    null,
    title,
    usage
      ? `${formatValue(usage.segments.reduce((sum, segment) => sum + segment.value, 0))} / ${formatValue(usage.max)}`
      : fallback,
    footer,
  );

export const RiSparklingFill = passthrough('span');
export const CountryFlag = ({ iso2 }: { iso2: string }) =>
  createElement('span', { 'data-country': iso2, 'aria-hidden': true });
export const Search = ({
  value,
  onChangeText,
  onValueChange,
  label,
}: {
  value: string;
  onChangeText?: (value: string) => void;
  onValueChange?: (value: string) => void;
  label: string;
}) =>
  createElement('input', {
    value,
    'aria-label': label,
    onChange: (event: { target: { value: string } }) =>
      (onValueChange ?? onChangeText)?.(event.target.value),
  });

export const CoverHeader = passthrough('div');
export const H2 = Text;

export const useSurfaceFill = () => '#ffffff';
export const ListItem = ({
  person,
  supporting,
  trailing,
  onPress,
}: {
  person?: { name: string; subtitle?: string };
  supporting?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
}) =>
  createElement(
    'div',
    null,
    createElement(
      'button',
      { type: 'button', onClick: onPress },
      person?.name,
      person?.subtitle ? createElement('span', null, person.subtitle) : null,
      supporting ? createElement('span', null, supporting) : null,
    ),
    trailing,
  );

export const Item = ({
  title,
  subtitle,
  leading,
  trailing,
  children,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) =>
  createElement(
    onPress ? 'button' : 'div',
    {
      ...(onPress ? { type: 'button', onClick: onPress, disabled } : {}),
      'aria-label': accessibilityLabel,
    },
    leading,
    children ?? title,
    children == null ? subtitle : null,
    trailing,
  );

export const Textarea = ({
  value,
  onValueChange,
  label,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  label?: string;
}) =>
  createElement('textarea', {
    value,
    'aria-label': label,
    onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value),
  });

export const Box = passthrough('div');
export const useOverlayLayerContext = () => ({ root: 1010, backdrop: 1010, surface: 1011 });
export const isTopmostOverlayLayer = jest.fn(() => true);

/** `@oxy.so/bloom/hooks`: motion allowed, and the native focus move inert (web tests own focus). */
export const usePrefersReducedMotion = (): boolean => false;
export const useItemAccessibilityFocus =
  (_current: string | null) =>
  (_key: string, _view: unknown): void =>
    undefined;

/** `@oxy.so/bloom/motion` `ScreenTransition`: its children, the direction it would travel recorded. */
export const ScreenTransition = ({
  children,
  direction,
}: {
  children?: ReactNode;
  direction: 'forward' | 'backward';
} & Record<string, unknown>) =>
  createElement(
    'div',
    { 'data-testid': 'screen-transition', 'data-direction': direction },
    children,
  );

/** `@oxy.so/bloom/carousel` `CarouselDots`: decorative without `onIndexChange`, as the real one. */
export const CarouselDots = ({
  count,
  index,
  testID,
}: { count: number; index: number; testID?: string } & Record<string, unknown>) =>
  createElement('div', {
    'aria-hidden': 'true',
    'data-testid': testID,
    'data-count': count,
    'data-index': index,
  });

/** `@oxy.so/bloom/phone-input`: enough of the country table to hold a dial code. */
export const COUNTRIES = [{ iso2: 'US', dial: '1', name: 'United States' }];
export const findCountry = (iso2: string) =>
  COUNTRIES.find((country) => country.iso2 === iso2) ?? COUNTRIES[0];
export const PhoneInput = () => null;
