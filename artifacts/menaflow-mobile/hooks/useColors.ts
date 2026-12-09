import { useColorScheme } from 'react-native';
import colors from '@/constants/colors';
import { useAppearanceMode } from '@/lib/appearance';

/**
 * Returns the design tokens for the current color scheme.
 *
 * The returned objects are the two module-level palettes themselves — not a
 * copy. `useColors()` used to spread a new object on every render, so `colors`
 * changed identity constantly: 67 components call this hook and anything that
 * put the palette in a `useMemo`/`useEffect` dependency (or a `React.memo`
 * props comparison) re-ran on every render. Returning a stable reference per
 * scheme keeps those dependencies meaningful; token values never mutate, so
 * sharing the object is safe.
 *
 * Scheme-independent scales (typography, spacing, radius) live in
 * `constants/design.ts`.
 */
export function useColors() {
  const scheme = useColorScheme();
  const appearanceMode = useAppearanceMode();
  const activeScheme = appearanceMode === 'system' ? scheme : appearanceMode;
  return activeScheme === 'dark' ? colors.dark : colors.light;
}
