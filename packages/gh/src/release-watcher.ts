import { createHash } from 'node:crypto';
import { defineWatcher, type Found, type PollContext } from './events.js';

// One release as tf keeps it on disk for dirsql (#3397).
export interface Release {
  id: number;
  tag: string;
  name: string | null;
  // The branch or commit GitHub tagged.
  target: string;
  url: string;
  draft: boolean;
  prerelease: boolean;
  createdAt: string;
  publishedAt: string | null;
}

interface ListedRelease {
  id: number;
  tag_name: string;
  name?: string | null;
  target_commitish?: string;
  html_url: string;
  draft?: boolean;
  prerelease?: boolean;
  created_at: string;
  published_at?: string | null;
}

const toRelease = (listed: ListedRelease): Release => ({
  id: listed.id,
  tag: listed.tag_name,
  name: listed.name ?? null,
  target: listed.target_commitish ?? '',
  url: listed.html_url,
  draft: listed.draft === true,
  prerelease: listed.prerelease === true,
  createdAt: listed.created_at,
  publishedAt: listed.published_at ?? null,
});

// The newest 100 hold the latest release, which is all tf reads; an unchanged page is a free 304.
const changed = async ({ get }: PollContext): Promise<Found<Release[]>[]> => {
  const listed = await get<ListedRelease[]>('GET /repos/{owner}/{repo}/releases', { per_page: 100 });
  const releases = (Array.isArray(listed) ? listed : []).map(toRelease);
  const key = createHash('sha256').update(JSON.stringify(releases)).digest('hex');
  return [{ type: 'releases.changed', key, data: releases }];
};

// The whole list each time, so a deleted release leaves the copy too.
export const releaseWatcher = () =>
  defineWatcher({
    types: ['releases.changed'],
    interval: 5 * 60_000,
    webhook: { event: 'release', changes: (_event, context) => changed(context) },
    poll: changed,
  });
