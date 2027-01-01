import {createContext, useContext} from 'react';

// Values match :root in android/assets/style.css.
const dark = {
  bg: '#141414', elevated: '#202020', panel: '#242424', raised: '#303030', code: '#1c1c1c', sheet: '#202020', field: '#303030',
  ink: '#f4f4f4', dim: '#bcbcbc', soft: '#999999', line: '#343434', pressed: '#ffffff10',
  accent: '#80b4fa', tint: '#1e2d48', primary: '#89b4ff', onPrimary: '#0c1424',
  compact: '#414141', compactButton: '#505050', compactInk: '#dddddd',
  bad: '#f0a39e', error: '#3a2426', shade: '#040508c0',
};
export type Colors = typeof dark;
const light: Colors = {
  bg: '#f6f7f9', elevated: '#ffffff', panel: '#eef0f4', raised: '#e2e5eb', code: '#e8eaee', sheet: '#ffffff', field: '#eef0f4',
  ink: '#1a1c21', dim: '#525863', soft: '#6a707c', line: '#d4d8e0', pressed: '#1017220c',
  accent: '#2f5fad', tint: '#dfe9fb', primary: '#3a6fc4', onPrimary: '#ffffff',
  compact: '#ffffff', compactButton: '#eef0f4', compactInk: '#525863',
  bad: '#b3403d', error: '#fdecea', shade: '#13171f40',
};
export const palettes = {dark, light};
/** Inbox tile and project colors, the same in both themes. */
export const TILE = {agents: '#f4631b', attention: '#e89518', working: '#288bff', review: '#ef4299', project: '#9966ff'};

// Android ignores fontWeight for custom families, so each weight is its own family.
export const fonts = {regular: 'Geist_400Regular', medium: 'Geist_500Medium', semibold: 'Geist_600SemiBold', mono: 'GeistMono_400Regular'};
export const GUTTER = 20;
/** Page and transcript widths from the original layout. */
export const column = (maxWidth: number) => ({width: '100%', maxWidth, alignSelf: 'center', paddingHorizontal: GUTTER}) as const;

export const ThemeContext = createContext<{colors: Colors; dark: boolean}>({colors: dark, dark: true});
export const useColors = () => useContext(ThemeContext).colors;
