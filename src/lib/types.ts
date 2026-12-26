export type FileKind = 'gallery' | 'drive';
export type Section = 'blog' | FileKind | 'mail';
export type Summary = { counts: Record<Section, number>; canSend: boolean };

export const POST_BODY_LIMIT = 120000;
export type PostSummary = {
  id: string; slug: string; date: string; title: string; category: string; published: boolean;
};
export type Post = PostSummary & { body: string };

export type FileDetails = {
  id: string; name: string; folder: string; published: boolean;
};
export type StoredFile = FileDetails & {
  bytes: number; width: number | null; height: number | null;
};

export const PART_BYTES = 96 * 1024 * 1024;
export const MAX_DRIVE_BYTES = PART_BYTES * 10_000;
export const partCount = (bytes: number) => Math.ceil(bytes / PART_BYTES);
export const partBytes = (bytes: number, part: number) => Math.min(PART_BYTES, bytes - (part - 1) * PART_BYTES);
export type PendingUpload = FileDetails & {
  bytes: number; fingerprint: string; uploaded: number;
};

export type MailItem = {
  id: string; sender: string; address: string; date: string; subject: string; body: string;
  folder: 'inbox' | 'archive' | 'trash'; unread: boolean; starred: boolean; draft: string;
};
export type MailPatch = Partial<Pick<MailItem, 'folder' | 'unread' | 'starred' | 'draft'>>;
