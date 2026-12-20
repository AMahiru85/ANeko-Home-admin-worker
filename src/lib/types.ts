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

export type MailItem = {
  id: string; sender: string; address: string; date: string; subject: string; body: string;
  folder: 'inbox' | 'archive' | 'trash'; unread: boolean; starred: boolean; draft: string;
};
export type MailPatch = Partial<Pick<MailItem, 'folder' | 'unread' | 'starred' | 'draft'>>;
