import type {ReactNode} from 'react';
import {Pressable, Text as RNText, View, type PressableProps, type TextProps, type ViewStyle} from 'react-native';
import Svg, {Path, SvgXml} from 'react-native-svg';
import {ICONS} from './icons';
import {fonts, useColors, type Colors} from './theme';

const variants = {
  h1: {fontFamily: fonts.semibold, fontSize: 28, lineHeight: 34, letterSpacing: -1.2},
  title: {fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.3},
  label: {fontFamily: fonts.medium, fontSize: 15, lineHeight: 21, letterSpacing: -0.15},
  body: {fontFamily: fonts.regular, fontSize: 15, lineHeight: 22.5},
  answer: {fontFamily: fonts.regular, fontSize: 17, lineHeight: 25},
  small: {fontFamily: fonts.regular, fontSize: 13, lineHeight: 19},
  mono: {fontFamily: fonts.mono, fontSize: 13, lineHeight: 20},
  path: {fontFamily: fonts.mono, fontSize: 12, lineHeight: 18},
} as const;

export function Text({v = 'body', c = 'ink', style, ...props}: TextProps & {v?: keyof typeof variants; c?: keyof Colors}) {
  const colors = useColors();
  return <RNText {...props} style={[variants[v], {color: colors[c]}, style]} />;
}

export type IconName = keyof typeof ICONS;
export function Icon({name, size = 20, color, stroke = 1.7}: {name: IconName; size?: number; color?: string; stroke?: number}) {
  const c = useColors();
  const tint = color ?? c.ink;
  const xml = `<svg viewBox="0 0 24 24" fill="none" stroke="${tint}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name].replaceAll('currentColor', tint)}</svg>`;
  return <SvgXml xml={xml} width={size} height={size} />;
}

export function Button({label, onPress, tone = 'secondary', icon, disabled, style}: {
  label: string; onPress: () => void; tone?: 'primary' | 'secondary' | 'danger'; icon?: IconName; disabled?: boolean; style?: ViewStyle;
}) {
  const c = useColors();
  const front = {primary: c.onPrimary, secondary: c.ink, danger: c.bad}[tone];
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({pressed}) => [{
        minHeight: 48, paddingHorizontal: 12, borderRadius: 12, backgroundColor: tone === 'primary' ? c.primary : c.field, flexDirection: 'row', gap: 8,
        alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.48 : pressed ? 0.8 : 1,
      }, style]}>
      {icon && <Icon name={icon} size={18} color={front} />}
      <Text v="label" numberOfLines={1} style={{color: front, fontFamily: tone === 'primary' ? fonts.semibold : fonts.medium}}>{label}</Text>
    </Pressable>
  );
}

/** A 44px target. `disc` draws the smaller filled circle used in the composers. */
export function IconButton({name, label, onPress, disabled, color, disc, fill, iconSize = 20, stroke, size = 44}: {
  name: IconName; label: string; onPress: () => void; disabled?: boolean; color?: string; disc?: string; fill?: string; iconSize?: number; stroke?: number; size?: number;
}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={({pressed}) => ({
        width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: fill ?? (pressed && !disc ? c.pressed : 'transparent'), opacity: disabled ? 0.48 : pressed ? 0.75 : 1,
      })}>
      <View style={disc ? {width: 36, height: 36, borderRadius: 18, backgroundColor: disc, alignItems: 'center', justifyContent: 'center'} : null}>
        <Icon name={name} size={iconSize} color={color} stroke={stroke} />
      </View>
    </Pressable>
  );
}

export function Row({icon, iconColor, iconSize = 18, leading, title, note, trailing, chevron, selected, divider, large, muted, height = 52, inset = 0, ...props}: Omit<PressableProps, 'style' | 'children'> & {
  icon?: IconName; iconColor?: string; iconSize?: number; leading?: ReactNode; title: string; note?: ReactNode; trailing?: ReactNode;
  chevron?: boolean; selected?: boolean; divider?: boolean; large?: boolean; muted?: boolean; height?: number; inset?: number;
}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{selected, disabled: !!props.disabled}} {...props}
      style={({pressed}) => ({
        minHeight: height, paddingVertical: note ? 9 : 0, paddingHorizontal: inset, marginHorizontal: -inset, borderRadius: inset ? 12 : 0, flexDirection: 'row', alignItems: 'center', gap: 12,
        backgroundColor: pressed ? c.pressed : selected && inset ? c.field : 'transparent', opacity: props.disabled ? 0.48 : 1,
      })}>
      {leading ?? (icon && <Icon name={icon} size={iconSize} color={iconColor ?? (selected && !inset ? c.accent : c.dim)} />)}
      <View style={{flex: 1, gap: 2}}>
        <Text v="label" c={selected && !inset ? 'accent' : muted ? 'dim' : 'ink'} numberOfLines={1} style={large && {fontSize: 16, lineHeight: 22}}>{title}</Text>
        {typeof note === 'string' ? <Text v="small" c="dim">{note}</Text> : note}
      </View>
      {trailing}
      {chevron && <Icon name="right" size={18} color={c.dim} />}
      {divider && <View style={{position: 'absolute', left: inset + 34, right: inset + 4, bottom: 0, height: 1, backgroundColor: c.line, opacity: 0.5}} />}
    </Pressable>
  );
}

export const Caption = ({children}: {children: string}) => <Text v="small" c="dim" style={{fontFamily: fonts.medium, marginTop: 8}}>{children}</Text>;

export function Segments<T extends string>({options, value, onChange}: {options: {value: T; label: string}[]; value?: T; onChange: (value: T) => void}) {
  const c = useColors();
  return (
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 4}}>
      {options.map(option => {
        const on = option.value === value;
        return (
          <Pressable key={option.value} accessibilityRole="button" accessibilityState={{selected: on}} onPress={() => onChange(option.value)}
            style={{flexGrow: 1, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.tint : c.field}}>
            <Text v="label" c={on ? 'accent' : 'ink'} style={{fontSize: 14}}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The round Sonic badge: ink disc, background-colored mark. */
export function Badge({size = 36}: {size?: number}) {
  const c = useColors();
  return <View style={{width: size, height: size, borderRadius: size / 2, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center'}}><Icon name="mark" size={size * 2 / 3} color={c.bg} /></View>;
}

const PI: [string, string][] = [
  ['#f09082', 'M165.29 165.29h352.07V400H400V282.65H165.29Z'],
  ['#4d9abf', 'M165.29 282.65h117.36V400H400v117.36H282.65v117.36H165.29Z'],
  ['#f1be58', 'M517.36 400h117.36v234.72H517.36Z'],
];
const CURSOR = 'M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z';
/** Harness logos, embedded so they work offline. */
export function HarnessMark({id, size = 18}: {id: 'pi' | 'cursor' | 'opencode'; size?: number}) {
  const c = useColors();
  if (id === 'pi') return <Svg width={size} height={size} viewBox="165.29 165.29 469.43 469.43">{PI.map(([fill, d]) => <Path key={fill} fill={fill} d={d} />)}</Svg>;
  if (id === 'cursor') return <Svg width={size} height={size} viewBox="0 0 466.73 532.09"><Path fill={c.ink} d={CURSOR} /></Svg>;
  return (
    <Svg width={size} height={size} viewBox="128 96 256 320">
      <Path fill={c.soft} d="M320 224V352H192V224H320Z" />
      <Path fill={c.ink} fillRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" />
    </Svg>
  );
}
export const HARNESS_NAMES = {pi: 'Pi Durable', cursor: 'Cursor', opencode: 'OpenCode'} as const;
