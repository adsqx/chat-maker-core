// Equal-scope bundle sizes. Build Core and the adapters first. node sizes.mjs
import {size, version} from './lib.mjs';

const take = (module, names) => `export {${names}} from '${module}';`;
const scenarios = {
  'Stream Markdown safely into one element, no framework': {
    'chat-maker-core FieldRenderer': take('@adsq/chat-maker-core/runtime', 'FieldRenderer'),
    'streaming-markdown (no URL filtering)': take('streaming-markdown', 'parser, default_renderer, parser_write, parser_end'),
    'marked + DOMPurify': take('marked', 'marked') + "export {default as purify} from 'dompurify';",
    'markdown-it (HTML off)': "export {default as markdownIt} from 'markdown-it';",
    'micromark + GFM': take('micromark', 'micromark') + take('micromark-extension-gfm', 'gfm, gfmHtml'),
  },
  'Stream Markdown in a React 19 component (React external)': {
    'chat-maker-react MessageField': take('@adsq/chat-maker-react', 'MessageField'),
    'react-markdown + remark-gfm': "export {default as Markdown} from 'react-markdown'; export {default as gfm} from 'remark-gfm';",
    streamdown: take('streamdown', 'Streamdown'),
  },
  'Stream Markdown in a Solid component (Solid external)': {
    'chat-maker-solid MessageField': take('@adsq/chat-maker-solid', 'MessageField'),
    'solid-markdown (no GFM)': "export * from 'solid-markdown';",
  },
  'Stream Markdown in an Angular 20 component (Angular and RxJS external)': {
    'chat-maker-angular MessageFieldDirective': take('@adsq/chat-maker-angular', 'MessageFieldDirective'),
    'ngx-markdown + marked': take('ngx-markdown', 'MarkdownComponent, provideMarkdown'),
  },
  'React: message list, streamed Markdown answer, send/stop/regenerate': {
    'chat-maker-react: ChatMaker + useChatSession + openaiChat':
      take('@adsq/chat-maker-react', 'ChatMaker') + take('@adsq/chat-maker-react/session', 'useChatSession') +
      take('@adsq/chat-maker-core/presets', 'openaiChat'),
    'AI SDK: useChat + react-markdown + remark-gfm (no list component)':
      take('@ai-sdk/react', 'useChat') + take('ai', 'DefaultChatTransport') +
      "export {default as Markdown} from 'react-markdown'; export {default as gfm} from 'remark-gfm';",
    'assistant-ui: primitives + local runtime + markdown':
      take('@assistant-ui/react', 'AssistantRuntimeProvider, ThreadPrimitive, MessagePrimitive, ComposerPrimitive, ActionBarPrimitive, BranchPickerPrimitive, useLocalRuntime') +
      take('@assistant-ui/react-markdown', 'MarkdownTextPrimitive') + "export {default as gfm} from 'remark-gfm';",
    'chatscope: list and input only (no Markdown, no transport)':
      take('@chatscope/chat-ui-kit-react', 'MainContainer, ChatContainer, MessageList, Message, MessageInput'),
  },
  'Solid: the same scope': {
    'chat-maker-solid: ChatMaker + createSession + openaiChat':
      take('@adsq/chat-maker-solid', 'ChatMaker') + take('@adsq/chat-maker-solid/session', 'createSession') +
      take('@adsq/chat-maker-core/presets', 'openaiChat'),
    'AI SDK 1.x: useChat + solid-markdown (no list component)': take('@ai-sdk/solid', 'useChat') + "export * from 'solid-markdown';",
  },
  'Angular: the same scope': {
    'chat-maker-angular: ChatMaker + injectChatSession + openaiChat':
      take('@adsq/chat-maker-angular', 'ChatMaker') + take('@adsq/chat-maker-angular/session', 'injectChatSession') +
      take('@adsq/chat-maker-core/presets', 'openaiChat'),
    'AI SDK: Chat + ngx-markdown + marked (no list component)':
      take('@ai-sdk/angular', 'Chat') + take('ai', 'DefaultChatTransport') + take('ngx-markdown', 'MarkdownComponent, provideMarkdown'),
  },
};
const packages = ['streaming-markdown', 'marked', 'dompurify', 'markdown-it', 'micromark', 'react-markdown', 'remark-gfm', 'streamdown',
  'solid-markdown', 'ngx-markdown', 'ai', '@ai-sdk/react', '@ai-sdk/solid', '@ai-sdk/angular', '@assistant-ui/react',
  '@assistant-ui/react-markdown', '@chatscope/chat-ui-kit-react'];
console.log('Versions: ' + packages.map(name => name + ' ' + version(name)).join(', ') + '\n');
for (const [title, entries] of Object.entries(scenarios)) {
  console.log(`**${title}**\n\n| bundle | initial | loaded later |\n| --- | ---: | ---: |`);
  for (const [name, contents] of Object.entries(entries)) {
    const {initial, lazy} = await size(contents);
    console.log(`| ${name} | ${(initial / 1000).toFixed(1)} kB | ${lazy ? (lazy / 1000).toFixed(1) + ' kB' : ''} |`);
  }
  console.log();
}
