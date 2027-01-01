import {useEffect, useRef, useState, type ComponentRef} from 'react';
import {Keyboard, Platform, Pressable, TextInput, View} from 'react-native';
import {currentThread, elapsed, needsProvider, setDraft, stop, submit, useStore} from '../state/store';
import {activeCalls} from '../state/transcript';
import {HARNESS_NAMES, HarnessMark, Icon, IconButton, Text} from '../ui/kit';
import {fonts, useColors} from '../ui/theme';
import {Pulse} from './status';

/** Live status. The timer counts only while the model reports that it is thinking. */
export function Activity({onReview}: {onReview: () => void}) {
  const c = useColors();
  const s = useStore();
  const run = s.current ? s.runs[s.current] : undefined;
  const [, tick] = useState(0);
  const tool = activeCalls(s.items);
  const thinking = s.thinkingSince !== null && !tool;
  useEffect(() => {
    if (!thinking) return;
    const timer = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [thinking]);
  if (!run && s.phase !== 'starting') return null;
  const label = s.phase === 'starting' ? 'Opening workspace…' : run === 'Stopping' ? 'Stopping…' : s.approval ? 'Waiting for approval' : tool || s.activity;
  return (
    <View style={{flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, minHeight: 44}}>
      <Pulse color={c.accent} />
      <Text accessibilityLiveRegion="polite" c="dim" numberOfLines={1} style={{flexShrink: 1}}>{label}</Text>
      {thinking && <Text c="dim" style={{fontVariant: ['tabular-nums']}}>{elapsed(s.thinkingSince!)}</Text>}
      <View style={{flex: 1}} />
      {s.approval && <Pressable accessibilityRole="button" onPress={onReview} style={{minHeight: 44, paddingHorizontal: 12, justifyContent: 'center'}}><Text v="label" c="accent">Review</Text></Pressable>}
    </View>
  );
}

// Keep the field focused when its toolbar is clicked in a browser, as the WebView did.
const keepFocus = Platform.OS === 'web' ? ({onMouseDown: (e: {preventDefault(): void}) => e.preventDefault()} as object) : null;

/** One pill at rest. It opens into an editor with the model and actions below. */
export function Composer({onModel, onAccounts}: {onModel: () => void; onAccounts: () => void}) {
  const c = useColors();
  const s = useStore();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    // Android can hide the keyboard without moving focus.
    const hidden = Keyboard.addListener('keyboardDidHide', () => input.current?.blur());
    return () => hidden.remove();
  }, []);
  const thread = currentThread(s);
  if (!thread) return null;
  const draft = s.drafts[thread.session] ?? '';
  const run = s.runs[thread.session];
  const choosing = s.phase === 'choose';
  const blocked = needsProvider(s);
  const compact = !editing && !draft && !choosing;
  const canSend = !!draft.trim() && s.phase === 'ready' && !blocked && run !== 'Stopping';
  const placeholder = run || s.items.length || thread.title ? 'Follow up…'
    : thread.harness ? `What should ${thread.harness === 'pi' ? 'Pi' : HARNESS_NAMES[thread.harness]} do?` : 'What should we build?';
  const send = () => {
    submit();
    input.current?.blur();
  };
  return (
    <View>
      {blocked && (
        <Pressable accessibilityRole="button" onPress={onAccounts} style={{minHeight: 44, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center'}}>
          <Text v="label" c="accent" style={{fontSize: 14}}>Connect a provider to send tasks</Text><Icon name="right" size={16} color={c.accent} />
        </Pressable>
      )}
      <View style={{flexDirection: compact ? 'row' : 'column', padding: 6, borderRadius: 28, borderWidth: 1, borderColor: c.line, backgroundColor: compact ? c.compact : c.elevated}}>
        {editing && <Pressable accessibilityRole="button" accessibilityLabel="Dismiss keyboard" onPress={() => input.current?.blur()} style={{height: 22, alignItems: 'center', justifyContent: 'center'}}>
          <View style={{width: 36, height: 5, borderRadius: 5, backgroundColor: c.line}} />
        </Pressable>}
        <TextInput key="draft" ref={input} multiline maxLength={64000} value={draft} onChangeText={text => setDraft(thread.session, text)} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
          accessibilityLabel="Message" placeholder={placeholder} placeholderTextColor={compact ? c.dim : c.soft} selectionColor={c.accent} rows={1}
          onKeyPress={e => {
            const key = e.nativeEvent as typeof e.nativeEvent & {ctrlKey?: boolean; metaKey?: boolean};
            if (key.key === 'Enter' && (key.ctrlKey || key.metaKey) && canSend) send();
          }}
          style={[{color: c.ink, fontFamily: fonts.regular, fontSize: 16, lineHeight: 24, textAlignVertical: 'top', paddingHorizontal: compact ? 12 : 10},
            compact ? {flex: 1, height: 44, paddingVertical: 10} : {minHeight: 72, maxHeight: 160, paddingVertical: 4}, {outlineStyle: 'none'} as object]} />
        <View {...keepFocus} style={{flexDirection: 'row', alignItems: 'center', minHeight: 44}}>
          {!compact && (
            <Pressable accessibilityRole="button" accessibilityLabel={choosing ? 'Choose a harness and model' : `Model and reasoning: ${s.model?.name ?? 'none'}`} disabled={!!run || s.phase === 'starting'} onPress={onModel}
              style={({pressed}) => ({flexShrink: 1, minHeight: 44, paddingLeft: 10, paddingRight: 8, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: pressed ? c.pressed : 'transparent'})}>
              {thread.harness ? <HarnessMark id={thread.harness} size={18} /> : <Icon name="layers" size={16} color={c.dim} />}
              <Text v="label" c="dim" numberOfLines={1} style={{flexShrink: 1}}>{choosing ? 'Choose harness' : s.model?.name || s.model?.id || 'Model'}</Text>
              <Icon name="down" size={16} color={c.dim} />
            </Pressable>
          )}
          {!compact && <View style={{flex: 1}} />}
          {run && canSend && <Pressable accessibilityRole="button" onPress={send} style={{minHeight: 44, paddingHorizontal: 12, justifyContent: 'center'}}><Text v="label" c="accent">Steer</Text></Pressable>}
          {run ? <IconButton name="stop" label="Stop" disc={c.ink} color={c.bg} disabled={run === 'Stopping'} onPress={stop} />
            : !!draft.trim() && <IconButton name="up" label="Send" stroke={2.2} disc={c.ink} color={c.bg} disabled={!canSend} onPress={send} />}
        </View>
      </View>
    </View>
  );
}
