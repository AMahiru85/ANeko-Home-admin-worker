<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue';
import { Save } from '@lucide/vue';
import { errorMessage, get, post } from '../lib/api';
import type { MailSettingsFields, MailSettingsView } from '../lib/types';
import EditorHeader from './EditorHeader.vue';

const emit = defineEmits<{ saved: [canSend: boolean, reset: boolean] }>();
const endpoint = 'admin/mail/settings';
const dialog = ref<HTMLDialogElement>();
const closing = ref(false);
const profile = ref<MailSettingsView>(), fields = ref<MailSettingsFields>();
const imapPassword = ref(''), smtpPassword = ref(''), reusePassword = ref(true);
const loading = ref(false), saving = ref(false), problem = ref('');
const reuseImap = computed(() => !!fields.value?.imapHost && reusePassword.value);
let request: AbortController | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
onScopeDispose(() => {
  request?.abort();
  if (closeTimer) clearTimeout(closeTimer);
});

async function load() {
  request?.abort();
  const { signal } = request = new AbortController();
  loading.value = true;
  problem.value = '';
  try {
    const info = await get<MailSettingsView>(endpoint, signal);
    if (signal.aborted) return;
    profile.value = info;
    fields.value = { ...info.fields };
    reusePassword.value = !info.hasSmtpPassword;
  } catch (err) {
    if (!signal.aborted) problem.value = errorMessage(err);
  } finally { if (!signal.aborted) loading.value = false; }
}

function clear() {
  request?.abort();
  imapPassword.value = smtpPassword.value = '';
}

function closeSettings() {
  if (!dialog.value?.open || closing.value) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dialog.value.close();
    return;
  }
  closing.value = true;
  closeTimer = setTimeout(() => {
    dialog.value?.close();
    closing.value = false;
    closeTimer = undefined;
  }, 180);
}

function cancel(event: Event) {
  event.preventDefault();
  if (!saving.value) closeSettings();
}

function open() {
  if (!dialog.value || dialog.value.open) return;
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = undefined;
  closing.value = false;
  profile.value = fields.value = undefined;
  dialog.value.showModal();
  void load();
}
defineExpose({ open });

async function save(reset = false) {
  if (saving.value || loading.value || !fields.value || !profile.value || (!reset && profile.value.state !== 'ready')) return;
  if (reset && !confirm('清除后台保存的连接设置？邮件不会删除。之后将使用 Worker 中的邮箱配置（如有）。')) return;
  saving.value = true;
  problem.value = '';
  const { signal } = request = new AbortController();
  try {
    const result = reset ? await post<MailSettingsView>(endpoint + '/reset', {}, signal) :
      await post<MailSettingsView>(endpoint, { ...fields.value, imapPassword: imapPassword.value,
        smtpPassword: reuseImap.value ? null : smtpPassword.value }, signal);
    if (signal.aborted) return;
    imapPassword.value = smtpPassword.value = '';
    closeSettings();
    emit('saved', result.canSend, reset);
  } catch (err) {
    if (!signal.aborted) problem.value = errorMessage(err);
  } finally { saving.value = false; }
}
</script>

<template>
  <dialog ref="dialog" class="mail-settings-dialog" :class="{ 'is-closing': closing }"
    aria-label="邮箱设置" @cancel="cancel" @close="clear">
    <form class="editor mail-settings" @submit.prevent="save()">
      <EditorHeader title="邮箱设置" :busy="saving" @close="closeSettings" />
      <p v-if="loading" class="hint" role="status">正在读取设置…</p>
      <template v-else-if="profile && fields">
        <p v-if="profile.state === 'needs-key'" class="hint">请先给后台 Worker 添加机密 <code>MAIL_CONFIG_KEY</code>，然后重新检查。邮箱授权码不用填到 Worker 里。</p>
        <p v-else-if="profile.state === 'locked'" class="error" role="alert">无法读取已保存的设置。请恢复原来的 <code>MAIL_CONFIG_KEY</code>，或清除设置后重新填写。</p>
        <template v-else>
          <p class="hint">服务器留空可停用对应服务。更换服务器、端口或账号时，需要重新填写授权码。</p>
          <fieldset :disabled="saving" class="protocols">
            <section aria-labelledby="imap-settings-title">
              <h3 id="imap-settings-title">收信 · IMAP</h3>
              <div class="address">
                <label>IMAP 服务器<input v-model.trim="fields.imapHost" placeholder="imap.example.com" maxlength="253" autocapitalize="none" spellcheck="false"></label>
                <label>端口<input v-model.trim="fields.imapPort" placeholder="993" inputmode="numeric" maxlength="5"></label>
              </div>
              <label>IMAP 账号<input v-model.trim="fields.imapUser" placeholder="通常为完整邮箱地址" maxlength="320" :required="!!fields.imapHost" autocapitalize="none" spellcheck="false"></label>
              <label>IMAP 授权码<input v-model="imapPassword" type="password" autocomplete="new-password" maxlength="1024"
                :placeholder="profile.hasImapPassword ? '已设置，留空保留' : '应用专用密码或授权码'" :required="!!fields.imapHost && !profile.hasImapPassword"></label>
            </section>
            <section aria-labelledby="smtp-settings-title">
              <h3 id="smtp-settings-title">发信 · SMTP</h3>
              <div class="address">
                <label>SMTP 服务器<input v-model.trim="fields.smtpHost" placeholder="smtp.example.com" maxlength="253" autocapitalize="none" spellcheck="false"></label>
                <label>端口<input v-model.trim="fields.smtpPort" placeholder="465" inputmode="numeric" maxlength="5"></label>
              </div>
              <label>SMTP 账号<input v-model.trim="fields.smtpUser" placeholder="留空时使用 IMAP 账号" maxlength="320"
                :required="!!fields.smtpHost && !fields.imapHost" autocapitalize="none" spellcheck="false"></label>
              <label v-if="!reuseImap">SMTP 授权码<input v-model="smtpPassword" type="password" autocomplete="new-password" maxlength="1024"
                :placeholder="profile.hasSmtpPassword ? '已设置，留空保留' : '应用专用密码或授权码'" :required="!!fields.smtpHost && !profile.hasSmtpPassword"></label>
              <label v-if="fields.imapHost" class="check reuse"><input v-model="reusePassword" type="checkbox">与收信使用同一授权码</label>
            </section>
            <details>
              <summary>其他设置</summary>
              <div class="extras">
                <label>发件地址<input v-model.trim="fields.from" type="email" placeholder="留空时使用 SMTP 账号" maxlength="254"></label>
                <label>归档文件夹<input v-model.trim="fields.archiveFolder" placeholder="自动识别" maxlength="320"></label>
                <label>回收站文件夹<input v-model.trim="fields.trashFolder" placeholder="自动识别" maxlength="320"></label>
              </div>
            </details>
          </fieldset>
        </template>
      </template>
      <p v-if="problem" class="error" role="alert">{{ problem }}</p>
      <footer v-if="!loading">
        <button v-if="profile?.source === 'admin'" type="button" class="reset" :disabled="saving" @click="save(true)">清除后台设置</button>
        <button v-if="profile?.state === 'ready'" class="primary" :disabled="saving"><Save />{{ saving ? '正在保存…' : '保存设置' }}</button>
        <button v-else type="button" class="primary" :disabled="saving" @click="load">重新检查</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.hint { font-size: 14px; color: var(--quiet); margin-bottom: 18px }
.protocols { min-width: 0; padding: 0; margin: 0; border: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px }
.protocols section, .extras { display: grid; gap: 12px; align-content: start; min-width: 0 }
.protocols section { border: var(--divider); border-radius: calc(var(--radius) + 4px); padding: 14px }
.protocols h3 { font-size: 16px }
.address { display: grid; grid-template-columns: minmax(0, 1fr) 64px; gap: 8px }
.address input[inputmode=numeric] { padding-inline: 8px; font-variant-numeric: tabular-nums }
.reuse { display: flex; align-items: center; gap: 8px; min-height: 40px; cursor: pointer; font-size: 14px }
.reuse input { flex: none }
details { grid-column: 1 / -1; font-size: 14px; padding: 12px 14px; border-radius: var(--radius); background: var(--hover) }
summary { cursor: pointer; color: var(--prose) }
.extras { grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 12px }
footer .primary { margin-left: auto }
.reset { color: var(--quiet); padding: 8px 0; font-size: 14px }
@media (prefers-reduced-motion: no-preference) {
  .mail-settings-dialog[open] .mail-settings > .hint,
  .mail-settings-dialog[open] .protocols > section,
  .mail-settings-dialog[open] .protocols > details,
  .mail-settings-dialog[open] .mail-settings > footer {
    animation: mail-settings-rise .34s var(--ease) both;
  }
  .mail-settings-dialog[open] .mail-settings > .hint { animation-delay: 35ms }
  .mail-settings-dialog[open] .protocols > section:nth-of-type(2) { animation-delay: 70ms }
  .mail-settings-dialog[open] .protocols > details { animation-delay: 105ms }
  .mail-settings-dialog[open] .mail-settings > footer { animation-delay: 140ms }
  .mail-settings-dialog.is-closing { animation: mail-settings-close .18s ease-in both }
  .mail-settings-dialog.is-closing::backdrop { animation: mail-settings-backdrop-close .18s ease-in both }
  .protocols details[open] .extras { animation: mail-settings-rise .22s var(--ease) both }
}
@keyframes mail-settings-rise { from { opacity: 0; translate: 0 9px } }
@keyframes mail-settings-close { to { opacity: 0; translate: 0 8px; scale: .985 } }
@keyframes mail-settings-backdrop-close { to { opacity: 0 } }
@media (max-width: 640px) {
  .protocols, .extras { grid-template-columns: minmax(0, 1fr) }
}
</style>
