import type { ThemeMode } from './types'

export interface ThemeSpec {
  id: Exclude<ThemeMode, 'system'>
  label: string
  subtitle: string
  isDark: boolean
  bg: string
  rail: string
  panel: string
  accent: string
  symbolColor: string
}

export const THEME_SPECS: Record<Exclude<ThemeMode, 'system'>, ThemeSpec> = {
  light: {
    id: 'light',
    label: 'Paper',
    subtitle: 'Crisp daylight & ink',
    isDark: false,
    bg: '#fafafa',
    rail: '#f3f4f6',
    panel: '#ffffff',
    accent: '#111215',
    symbolColor: '#18181b'
  },
  sand: {
    id: 'sand',
    label: 'Warm Latte',
    subtitle: 'Soft parchment & espresso',
    isDark: false,
    bg: '#f5f0e8',
    rail: '#ece5da',
    panel: '#fbf8f3',
    accent: '#7c4d25',
    symbolColor: '#231e19'
  },
  dark: {
    id: 'dark',
    label: 'Carbon',
    subtitle: 'Pure matte OLED dark',
    isDark: true,
    bg: '#0a0a0c',
    rail: '#0e0f12',
    panel: '#131418',
    accent: '#f3f4f6',
    symbolColor: '#e4e4e7'
  },
  midnight: {
    id: 'midnight',
    label: 'Midnight',
    subtitle: 'Deep slate & sapphire',
    isDark: true,
    bg: '#0b101b',
    rail: '#0e1525',
    panel: '#131c2e',
    accent: '#60a5fa',
    symbolColor: '#e2e8f0'
  },
  forest: {
    id: 'forest',
    label: 'Emerald',
    subtitle: 'Botanical pine & mint',
    isDark: true,
    bg: '#09110e',
    rail: '#0d1713',
    panel: '#121f1a',
    accent: '#34d399',
    symbolColor: '#e2f1ea'
  }
}

export function resolveThemeSpec(mode: ThemeMode | undefined, systemPrefersDark: boolean): ThemeSpec {
  if (!mode || mode === 'system') {
    return systemPrefersDark ? THEME_SPECS.dark : THEME_SPECS.light
  }
  return THEME_SPECS[mode] ?? THEME_SPECS.light
}
