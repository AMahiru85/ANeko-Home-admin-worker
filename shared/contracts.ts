export type FileKind = 'gallery' | 'drive';
export type Section = 'blog' | FileKind | 'mail';
export type Summary = { counts: Record<Section, number>; canSend: boolean };

export const POST_BODY_LIMIT = 120000;
export const POST_TITLE_LIMIT = 180;
export const POST_CATEGORY_LIMIT = 48;
export const POST_SLUG_LIMIT = 100;
export const validSlug = (slug: string) => /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug);
export function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(day);
}
export type PostSummary = {
  id: string; slug: string; date: string; title: string; category: string; published: boolean;
};
export type Post = PostSummary & { body: string };

export type FileMeta = { name: string; folder: string; published: boolean };
export type FileFields = FileMeta & { id: string };
export type StoredFile = FileFields & {
  bytes: number; width: number | null; height: number | null;
};

export const PART_BYTES = 96 * 1024 * 1024;
export const SMALL_PART_BYTES = 32 * 1024 * 1024;
const MAX_PARTS = 10_000;
export const MAX_DRIVE_BYTES = PART_BYTES * MAX_PARTS;
export const smallPartSize = (bytes: number) => Math.max(SMALL_PART_BYTES, Math.ceil(bytes / MAX_PARTS));
export const partCount = (bytes: number, size = PART_BYTES) => Math.ceil(bytes / size);
export const partBytes = (bytes: number, part: number, size = PART_BYTES) => Math.min(size, bytes - (part - 1) * size);
export type UploadPlan = { id: string; parts: number[]; partSize: number };
export type PendingUpload = FileFields & {
  bytes: number; fingerprint: string; uploaded: number;
};

export const MAIL_BODY_LIMIT = 120000;
export const MAIL_TEXT_LIMIT = 30000;
export const MAIL_SUBJECT_LIMIT = 512;
export const MAIL_RAW_LIMIT = 8 * 1024 * 1024;
export const IMAP_DEFAULT_PORT = 993;
export const SMTP_DEFAULT_PORT = 465;

export type MailItem = {
  id: string; sender: string; address: string; date: string; subject: string; body: string;
  folder: 'inbox' | 'archive' | 'trash'; unread: boolean; starred: boolean; draft: string;
  bodyPending?: boolean;
};
export type MailPatch = Partial<Pick<MailItem, 'folder' | 'unread' | 'starred' | 'draft'>>;

export type MailSettingsFields = {
  imapHost: string; imapPort: string; imapUser: string; archiveFolder: string; trashFolder: string;
  smtpHost: string; smtpPort: string; smtpUser: string; from: string;
};
export type MailSettingsView = {
  fields: MailSettingsFields;
  source: 'worker' | 'admin';
  state: 'ready' | 'needs-key' | 'locked';
  hasImapPassword: boolean; hasSmtpPassword: boolean; canSend: boolean;
};
