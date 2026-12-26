import {useEffect} from 'react';
import {View} from 'react-native';
import Animated, {cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming} from 'react-native-reanimated';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {FadeInDown, FadeOutDown} from 'react-native-reanimated';
import {useStore} from '../state/store';
import {Text} from '../ui/kit';
import {useColors} from '../ui/theme';

export function Pulse({color, active = true, size = 6}: {color: string; active?: boolean; size?: number}) {
  const still = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (active && !still) opacity.set(withRepeat(withTiming(0.3, {duration: 900}), -1, true));
    else opacity.set(1);
    return () => cancelAnimation(opacity);
  }, [active, still, opacity]);
  const style = useAnimatedStyle(() => ({opacity: opacity.get()}));
  return <Animated.View style={[{width: size, height: size, borderRadius: size / 2, backgroundColor: color}, style]} />;
}

export function Toast() {
  const message = useStore(s => s.toast);
  const c = useColors();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => useStore.setState({toast: null}), 2800);
    return () => clearTimeout(timer);
  }, [message]);
  if (!message) return null;
  return (
    <View pointerEvents="none" style={{position: 'absolute', left: 0, right: 0, bottom: Math.max(insets.bottom, 24) + 64, alignItems: 'center', paddingHorizontal: 20}}>
      <Animated.View key={message.id} entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(140)} accessibilityLiveRegion="polite"
        style={{backgroundColor: c.ink, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, maxWidth: 480}}>
        <Text v="small" c="bg" numberOfLines={2}>{message.text}</Text>
      </Animated.View>
    </View>
  );
}
