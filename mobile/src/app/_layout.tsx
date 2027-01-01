import {Geist_400Regular} from '@expo-google-fonts/geist/400Regular';
import {Geist_500Medium} from '@expo-google-fonts/geist/500Medium';
import {Geist_600SemiBold} from '@expo-google-fonts/geist/600SemiBold';
import {GeistMono_400Regular} from '@expo-google-fonts/geist-mono/400Regular';
import {BottomSheetModalProvider} from '@gorhom/bottom-sheet';
import {useFonts} from 'expo-font';
import {Stack} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import {StatusBar} from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import {useEffect, useState} from 'react';
import {useColorScheme} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {KeyboardProvider} from 'react-native-keyboard-controller';
import {Toast} from '../components/status';
import {connect, useStore} from '../state/store';
import {palettes, ThemeContext} from '../ui/theme';

void SplashScreen.preventAutoHideAsync();

export default function Layout() {
  const [loaded, fontError] = useFonts({Geist_400Regular, Geist_500Medium, Geist_600SemiBold, GeistMono_400Regular});
  const [hydrated, setHydrated] = useState(useStore.persist.hasHydrated());
  const system = useColorScheme();
  const appearance = useStore(s => s.appearance);
  const dark = (appearance === 'system' ? system : appearance) !== 'light';
  const colors = dark ? palettes.dark : palettes.light;
  const ready = (loaded || !!fontError) && hydrated;

  useEffect(() => useStore.persist.onFinishHydration(() => setHydrated(true)), []);
  useEffect(() => {
    // Saved threads must be in place before the runtime reports on them.
    if (hydrated) connect();
  }, [hydrated]);
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);
  useEffect(() => void SystemUI.setBackgroundColorAsync(colors.bg), [colors.bg]);

  if (!ready) return null;
  return (
    <ThemeContext.Provider value={{colors, dark}}>
      <GestureHandlerRootView style={{flex: 1, backgroundColor: colors.bg}}>
        <KeyboardProvider>
          <BottomSheetModalProvider>
            <Stack screenOptions={{headerShown: false, contentStyle: {backgroundColor: colors.bg}}} />
            <Toast />
            <StatusBar style={dark ? 'light' : 'dark'} />
          </BottomSheetModalProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </ThemeContext.Provider>
  );
}
