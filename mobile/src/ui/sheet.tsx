import {BottomSheetBackdrop, BottomSheetModal, BottomSheetScrollView, BottomSheetTextInput} from '@gorhom/bottom-sheet';
import {useEffect, useRef, type ComponentProps, type ReactNode} from 'react';
import {BackHandler, Platform, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {IconButton, Text} from './kit';
import {fonts, GUTTER, useColors} from './theme';

/** A bottom sheet driven by `open`, sized to its content. Android Back closes it. */
export function Sheet({open, onClose, title, action, children}: {open: boolean; onClose: () => void; title: string; action?: ReactNode; children: ReactNode}) {
  const ref = useRef<BottomSheetModal>(null);
  // Dismissing a modal that was never presented leaves the library unable to open it.
  const shown = useRef(false);
  const c = useColors();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!open) {
      if (shown.current) ref.current?.dismiss();
      return;
    }
    shown.current = true;
    ref.current?.present();
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      ref.current?.dismiss();
      return true;
    });
    return () => back.remove();
  }, [open]);
  return (
    <BottomSheetModal ref={ref} onDismiss={() => {
      shown.current = false;
      onClose();
    }} topInset={insets.top + 24} enableDynamicSizing keyboardBehavior="interactive"
      keyboardBlurBehavior="restore" android_keyboardInputMode="adjustResize"
      backgroundStyle={{backgroundColor: c.sheet, borderRadius: 24}} handleStyle={{paddingTop: 6, paddingBottom: 0}} handleIndicatorStyle={{backgroundColor: c.soft, width: 36, height: 5, opacity: 0.65}}
      style={{maxWidth: 620, width: '100%', marginHorizontal: 'auto'}}
      backdropComponent={props => <BottomSheetBackdrop {...props} appearsOnIndex={0} disappearsOnIndex={-1} opacity={1} style={[props.style, {backgroundColor: c.shade}]} />}>
      <BottomSheetScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingHorizontal: GUTTER, paddingBottom: insets.bottom + 20, gap: 8}}>
        <View style={{minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4}}>
          <View style={{width: 44, marginLeft: -4}}><IconButton name="cross" label="Close" color={c.dim} fill={c.raised} onPress={() => ref.current?.dismiss()} /></View>
          <Text v="title" accessibilityRole="header" numberOfLines={2} style={{flex: 1, textAlign: 'center', fontSize: 16}}>{title}</Text>
          <View style={{width: 44}}>{action}</View>
        </View>
        {children}
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
}

/** Text input that keeps a sheet above the keyboard. */
export function SheetInput(props: ComponentProps<typeof TextInput>) {
  const c = useColors();
  const style = [{minHeight: 46, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.field, color: c.ink, fontFamily: fonts.regular, fontSize: 16}, props.style];
  // The sheet's own input relies on native focus handles that the web lacks.
  if (Platform.OS === 'web') return <TextInput placeholderTextColor={c.soft} {...props} style={style} />;
  return <BottomSheetTextInput placeholderTextColor={c.soft} {...(props as ComponentProps<typeof BottomSheetTextInput>)} style={style} />;
}
