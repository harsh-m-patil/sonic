import * as Clipboard from 'expo-clipboard';
import {marked, type Token, type Tokens} from 'marked';
import {memo, useMemo, useState, type ReactNode} from 'react';
import {ScrollView, View} from 'react-native';
import {toast} from '../state/store';
import {IconButton, Text} from './kit';
import {Text as Span} from 'react-native';
import {fonts, useColors} from './theme';

// Model output is rendered from tokens. Raw HTML stays text and images are never fetched.
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'"})[name]!);

export function CopyButton({label, text, size = 44}: {label: string; text: string; size?: number}) {
  const c = useColors();
  const [copied, setCopied] = useState(false);
  return <IconButton size={size} iconSize={16} name={copied ? 'check' : 'copy'} label={label} color={copied ? c.accent : c.soft} onPress={async () => {
    await Clipboard.setStringAsync(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }} />;
}

export function CodeBlock({code, language}: {code: string; language?: string}) {
  const c = useColors();
  return (
    <View style={{marginVertical: 12, borderRadius: 12, backgroundColor: c.code, overflow: 'hidden'}}>
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 12, paddingRight: 4, backgroundColor: c.panel}}>
        <Text v="path" c="ink">{language || 'text'}</Text>
        <CopyButton label="Copy code" text={code} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{padding: 12}}><Text v="mono" selectable>{code}</Text></ScrollView>
    </View>
  );
}

function Inline({tokens}: {tokens?: Token[]}): ReactNode {
  const c = useColors();
  return tokens?.map((token, i) => {
    const inner = 'tokens' in token && token.tokens ? <Inline tokens={token.tokens} /> : decode('text' in token ? String(token.text) : token.raw);
    switch (token.type) {
      case 'strong': return <Span key={i} style={{fontFamily: fonts.semibold}}>{inner}</Span>;
      case 'em': return <Span key={i} style={{fontStyle: 'italic'}}>{inner}</Span>;
      case 'del': return <Span key={i} style={{textDecorationLine: 'line-through'}}>{inner}</Span>;
      case 'codespan': return <Span key={i} style={{fontFamily: fonts.mono, fontSize: 15, backgroundColor: c.panel}}>{inner}</Span>;
      case 'br': return '\n';
      case 'link': return (
        <Span key={i} style={{color: c.accent, textDecorationLine: 'underline'}} accessibilityRole="link" onPress={async () => {
          await Clipboard.setStringAsync((token as Tokens.Link).href);
          toast('Link copied');
        }}>{inner}</Span>
      );
      default: return inner;
    }
  });
}

function Block({token}: {token: Token}): ReactNode {
  const c = useColors();
  switch (token.type) {
    case 'space': return null;
    case 'heading': {
      const {depth, tokens} = token as Tokens.Heading;
      return <Text v="title" accessibilityRole="header" style={{fontSize: depth === 1 ? 24 : depth === 2 ? 20 : 18, lineHeight: depth === 1 ? 32 : 27, marginTop: 18, marginBottom: 8}}><Inline tokens={tokens} /></Text>;
    }
    case 'code': return <CodeBlock code={(token as Tokens.Code).text} language={(token as Tokens.Code).lang} />;
    case 'blockquote': return <View style={{borderLeftWidth: 3, borderColor: c.soft, paddingHorizontal: 12, marginVertical: 12}}><Blocks tokens={(token as Tokens.Blockquote).tokens} /></View>;
    case 'hr': return <View style={{height: 1, backgroundColor: c.soft, marginVertical: 20}} />;
    case 'list': {
      const {items, ordered, start} = token as Tokens.List;
      return (
        <View style={{marginVertical: 8, gap: 5}}>
          {items.map((item, i) => (
            <View key={i} style={{flexDirection: 'row', gap: 6}}>
              <Text v="answer" c="dim" style={{minWidth: 18, textAlign: 'right', fontVariant: ['tabular-nums']}}>
                {item.task ? (item.checked ? '☑' : '☐') : ordered ? `${Number(start || 1) + i}.` : '•'}
              </Text>
              <View style={{flex: 1}}><Blocks tokens={item.tokens} /></View>
            </View>
          ))}
        </View>
      );
    }
    case 'table': {
      const {header, rows} = token as Tokens.Table;
      return (
        <View style={{borderWidth: 1, borderColor: c.soft, marginVertical: 12}}>
          {[header, ...rows].map((cells, r) => (
            <View key={r} style={{flexDirection: 'row', borderTopWidth: r ? 1 : 0, borderColor: c.soft, backgroundColor: r ? undefined : c.panel}}>
              {cells.map((cell, i) => (
                <Text key={i} selectable style={{flex: 1, paddingHorizontal: 12, paddingVertical: 8, borderLeftWidth: i ? 1 : 0, borderColor: c.soft, ...(r ? null : {fontFamily: fonts.semibold, textAlign: 'center'})}}><Inline tokens={cell.tokens} /></Text>
              ))}
            </View>
          ))}
        </View>
      );
    }
    default:
      return <Text v="answer" selectable style={token.type === 'paragraph' && {marginVertical: 7}}>{'tokens' in token && token.tokens ? <Inline tokens={token.tokens} /> : decode('text' in token ? String(token.text) : token.raw)}</Text>;
  }
}
const Blocks = ({tokens}: {tokens: Token[]}) => tokens.map((token, i) => <Block key={i} token={token} />);

export const Markdown = memo(function Markdown({children}: {children: string}) {
  const tokens = useMemo(() => marked.lexer(children), [children]);
  return <View><Blocks tokens={tokens} /></View>;
});
