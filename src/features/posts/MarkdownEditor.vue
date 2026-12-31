<script setup lang="ts">
import { Bold, CodeXml, Ellipsis, Eye, GitFork, Heading2, Image, Link, Pencil } from '@lucide/vue';
import { nextTick, ref } from 'vue';
import { POST_BODY_LIMIT } from '../../../shared/contracts';

const body = defineModel<string>({ required: true });
const area = ref<HTMLTextAreaElement>();
const preview = ref(false);
const unavailable = ref(false);
const expanded = ref(false);

// Only the selected span is replaced; the placeholder remains selected for typing.
type Format = { label: string; start: string; sample: string; end?: string; block?: boolean };
const heading = { label: '二级标题', start: '## ', sample: '标题', block: true };
const bold = { label: '粗体', start: '**', sample: '文字', end: '**' };
const link = { label: '链接', start: '[', sample: '链接文字', end: '](https://)' };
const image = { label: '图片', start: '![', sample: '图片说明', end: '](https://)' };
const code = { label: '代码块', start: '```js\n', sample: '代码', end: '\n```', block: true };
const github = { label: 'GitHub 仓库卡片', start: '::github{repo="', sample: 'owner/repo', end: '"}', block: true };
const tools = [
  { icon: Heading2, format: heading }, { icon: Bold, format: bold }, { icon: Link, format: link },
  { icon: Image, format: image }, { icon: CodeXml, format: code }, { icon: GitFork, format: github },
];
const extras: Format[] = [
  { label: '斜体', start: '*', sample: '文字', end: '*' },
  { label: '剧透', start: ':spoiler[', sample: '隐藏内容', end: ']' },
  { label: '引用', start: '> ', sample: '引用文字', block: true },
  { label: '任务', start: '- [ ] ', sample: '待办事项', block: true },
  { label: '表格', start: '| ', sample: '标题', end: ' | 内容 |\n| --- | --- |\n| A | B |', block: true },
  ...Object.entries({ note: '备注', tip: '提示', important: '重要', warning: '警告', caution: '注意' })
    .map(([name, label]) => ({ label, start: ':::' + name + '\n', sample: '内容', end: '\n:::', block: true })),
];

function insert(format: Format) {
  const input = area.value;
  if (!input) return;
  expanded.value = false;
  const { value, selectionStart: from, selectionEnd: to } = input;
  const selected = value.slice(from, to);
  let content = selected || format.sample;
  if (format === github && selected) content = selected.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$|\.git$/, '');
  const before = !format.block || !from || value.endsWith('\n\n', from) ? '' : value.endsWith('\n', from) ? '\n' : '\n\n';
  const after = !format.block || to === value.length || value.startsWith('\n\n', to) ? '' : value.startsWith('\n', to) ? '\n' : '\n\n';
  const prefix = before + format.start;
  const replacement = prefix + content + (format.end || '') + after;
  if (value.length - selected.length + replacement.length > POST_BODY_LIMIT) return;
  input.focus({ preventScroll: true });
  input.setRangeText(replacement, from, to, 'end');
  body.value = input.value;
  const url = selected && (format === link || format === image);
  const start = from + prefix.length + (url ? content.length + 2 : 0);
  input.setSelectionRange(start, start + (url ? 'https://'.length : content.length));
}

async function toggle() {
  expanded.value = false;
  unavailable.value = false;
  preview.value = !preview.value;
  if (!preview.value) {
    await nextTick();
    area.value?.focus({ preventScroll: true });
  }
}

function showPreview(event: Event) {
  const frame = event.target as HTMLIFrameElement;
  if (frame.contentDocument?.getElementById('preview')?.dataset.ready !== 'true') {
    unavailable.value = true;
    return;
  }
  frame.contentWindow?.postMessage({ type: 'aneko:preview', body: body.value }, location.origin);
}

function leaveTools(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) expanded.value = false;
}
</script>

<template>
  <div class="markdown">
    <div class="formats" role="group" aria-label="Markdown 工具" @focusout="leaveTools" @keydown.esc.stop="expanded = false">
      <template v-if="!preview">
        <button v-for="{ icon, format } in tools" :key="format.label" type="button"
          :class="{ github: format === github }" :title="format.label" :aria-label="format.label" @click="insert(format)">
          <component :is="icon" /><span v-if="format === github">GitHub</span>
        </button>
        <button type="button" title="更多格式" aria-label="更多格式" :aria-expanded="expanded" @click="expanded = !expanded"><Ellipsis /></button>
        <div class="extras" v-if="expanded">
          <button type="button" v-for="format in extras" :key="format.label" @click="insert(format)">{{ format.label }}</button>
        </div>
      </template>
      <span v-else>Markdown</span>
      <button class="mode" type="button" @click="toggle">
        <Pencil v-if="preview" /><Eye v-else />{{ preview ? '编辑' : '预览' }}
      </button>
    </div>
    <textarea v-show="!preview" ref="area" v-model="body" placeholder="用 Markdown 写点什么…" aria-label="正文"
      :maxlength="POST_BODY_LIMIT" @keydown.ctrl.b.prevent="insert(bold)" @keydown.meta.b.prevent="insert(bold)"
      @keydown.ctrl.k.prevent="insert(link)" @keydown.meta.k.prevent="insert(link)" @focus="expanded = false" />
    <template v-if="preview">
      <p v-if="!body.trim()" class="hint">写点内容再来预览吧</p>
      <p v-else-if="unavailable" class="hint">预览需要新版前台，请从同一域名的 /admin/ 打开后台。</p>
      <iframe v-else title="Markdown 预览" src="/blog/preview/" referrerpolicy="no-referrer" @load="showPreview" />
    </template>
  </div>
</template>

<style scoped>
.markdown { container-type: inline-size; }
.formats {
  position: relative; display: flex; align-items: center; gap: 2px; color: var(--quiet);
  font-size: 14px; border-block: var(--divider); padding: 5px 0; margin-bottom: 16px;
}
.formats button { min-width: 36px; height: 36px; justify-content: center; border-radius: 11px; gap: 5px; }
.formats button:is(:hover, [aria-expanded=true]) { color: var(--ink); background: var(--selection); }
.formats .github, .formats .mode { padding: 0 9px; }
.formats .mode { margin-left: auto; white-space: nowrap; color: var(--text); }
.extras {
  position: absolute; z-index: 1; top: 100%; left: 0; padding: 7px; border-radius: 16px; background: var(--surface);
  display: grid; grid-template-columns: repeat(5, 1fr); width: min(100%, 320px); box-shadow: 0 10px 36px rgb(41 41 41 / .1);
}
.markdown :is(textarea, iframe, .hint) { width: 100%; height: min(330px, 37svh); border: 0; display: block; }
textarea { resize: vertical; line-height: 1.75; color: var(--prose); padding: 4px 2px; }
.hint { text-align: center; color: var(--quiet); padding-top: 40px; }
@media (prefers-reduced-motion: no-preference) {
  .extras, iframe { animation: rise .18s var(--ease); }
}
@container (width < 406px) {
  .formats { gap: 0; }
  .formats .github :deep(svg) { display: none; }
  .formats button { min-width: 0; flex: 1; height: 38px; }
  .formats .github, .formats .mode { padding: 0; }
  .formats .github { min-width: 47px; }
  .formats .mode { flex: none; min-width: 50px; }
}
</style>
