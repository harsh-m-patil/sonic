import {memo} from 'react';
import {Pressable, ScrollView, View} from 'react-native';
import {describeCall, describeCalls, summarizeCalls, type Item, type ToolCall} from '../state/transcript';
import {Icon, Text} from '../ui/kit';
import {CopyButton, Markdown} from '../ui/markdown';
import {Sheet} from '../ui/sheet';
import {useColors} from '../ui/theme';
import {Pulse} from './status';

const clock = (time?: number) => (time ? new Date(time).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'}) : '');

export const TranscriptItem = memo(function TranscriptItem({item, first, onTools}: {item: Item; first?: boolean; onTools: (key: string) => void}) {
  const c = useColors();
  switch (item.kind) {
    case 'user':
      return (
        <View style={{alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '92%', marginTop: first ? 8 : 20, marginBottom: 14, gap: 4}}>
          <Text v="small" c="soft" style={{fontSize: 11, lineHeight: 16, paddingRight: 4}}>{clock(item.time)}</Text>
          <View style={{backgroundColor: c.panel, borderWidth: 1, borderColor: c.line, borderRadius: 18, borderBottomRightRadius: 4, paddingHorizontal: 14, paddingVertical: 11}}>
            {!!item.images && <Text v="small" c="dim">{item.images} {item.images === 1 ? 'image' : 'images'} attached</Text>}
            {!!item.body && <Text selectable style={{fontSize: 15.5, lineHeight: 24}}>{item.body}</Text>}
          </View>
          <CopyButton size={36} label="Copy message" text={item.body} />
        </View>
      );
    case 'answer':
      return (
        <View style={{marginVertical: 5}}>
          <Markdown>{item.body}</Markdown>
          {!item.streaming && <View style={{flexDirection: 'row', alignItems: 'center', marginLeft: -12}}><CopyButton label="Copy reply" text={item.body} /><Text v="small" c="soft">{clock(item.time)}</Text></View>}
        </View>
      );
    case 'tools': {
      const failed = item.calls.filter(call => call.status === 'failed').length;
      return (
        <Pressable accessibilityRole="button" accessibilityHint="Shows commands and output" onPress={() => onTools(item.key)}
          style={({pressed}) => ({minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, opacity: pressed ? 0.6 : 1})}>
          <Text c="dim" numberOfLines={1} style={{flexShrink: 1}}>{describeCalls(item.calls)}</Text>
          {failed > 0 && <Text v="small" c="bad">{failed} failed</Text>}
          <Icon name="right" size={16} color={c.soft} />
        </Pressable>
      );
    }
    case 'thought': return <Text c="dim" style={{marginTop: 12, marginBottom: 6}}>{item.body}</Text>;
    case 'notice': return <Text c="dim" selectable style={{fontSize: 14, marginVertical: 12}}>{item.body}</Text>;
    case 'error': return <View style={{backgroundColor: c.error, borderRadius: 8, padding: 12, marginVertical: 12}}><Text c="bad" selectable style={{fontSize: 14}}>{item.body}</Text></View>;
  }
});

function Output({text, label}: {text: string; label: string}) {
  const c = useColors();
  const shown = text.length > 12000 ? text.slice(0, 12000) + '\n… Preview truncated' : text;
  return (
    <View style={{borderRadius: 16, borderWidth: 1, borderColor: c.line, marginTop: 8, overflow: 'hidden'}}>
      <View style={{alignItems: 'flex-end', paddingHorizontal: 4}}><CopyButton size={36} label={`Copy ${label}`} text={text} /></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{paddingHorizontal: 12, paddingBottom: 12}}>
        <Text v="mono" c="soft" style={{lineHeight: 17, textAlign: 'right', paddingRight: 10, marginRight: 10, borderRightWidth: 1, borderColor: c.line}}>{shown.split('\n').map((_, i) => i + 1).join('\n')}</Text>
        <Text v="mono" c="dim" selectable style={{lineHeight: 17}}>{shown}</Text>
      </ScrollView>
    </View>
  );
}

export function OperationsSheet({calls, onClose}: {calls: ToolCall[]; onClose: () => void}) {
  const c = useColors();
  return (
    <Sheet open={calls.length > 0} onClose={onClose} title={calls.length ? summarizeCalls(calls) : ''}>
      {calls.map(call => (
        <View key={call.id} style={{paddingVertical: 4}}>
          <View style={{minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 8}}>
            <Text c={call.status === 'failed' ? 'bad' : 'dim'} style={{flex: 1, fontSize: 16}}>{describeCall(call)}</Text>
            {call.status === 'running' && <Pulse color={c.accent} />}
            {call.status === 'failed' && <Icon name="alert" size={16} color={c.bad} />}
          </View>
          {call.name === 'bash' && !!call.label && <Output text={call.label} label="command" />}
          {call.output !== undefined && <Output text={call.output || 'No output'} label="output" />}
        </View>
      ))}
    </Sheet>
  );
}
