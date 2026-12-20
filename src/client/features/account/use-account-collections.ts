import { useLatestRequest } from '../../lib/use-async-guards';
import { useCallback, useState } from 'react';
import type {
  ArcadeGameId,
  ArcadeUserBestEntry,
  ArcadeUserBestsResponse,
  Library,
  UserBookmarkItem,
  UserBookmarksResponse,
  UserSkySpot,
  UserSkySpotsResponse,
} from '../../../shared/types';
import { apiJson } from '../../lib/api';
import { fetchCachedJson, getCachedSnapshot } from '../../lib/data-cache';

type ClipboardMineDrop = {
  code: string;
  byteSize: number;
  burnAfterRead: boolean;
  views: number;
  maxViews: number;
  expiresAt: string;
  createdAt: string;
};

export function useAccountCollections(
  user: { id: string } | null,
  setFeedback: (message: { kind: 'ok' | 'err'; text: string } | null) => void,
) {
  // Collections state
  const [collectionsLoading, setCollectionsLoading] = useState(false);
  const [arcadeBests, setArcadeBests] = useState<Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>>(
    {},
  );
  const [bookmarks, setBookmarks] = useState<UserBookmarkItem[]>([]);
  const [skySpots, setSkySpots] = useState<UserSkySpot[]>([]);
  const [clipboardDrops, setClipboardDrops] = useState<ClipboardMineDrop[]>([]);
  const [library, setLibrary] = useState<Library | null>(() =>
    getCachedSnapshot<Library>('/api/library'),
  );
  const loadCollectionsGuard = useLatestRequest(user?.id);
  const loadCollections = useCallback(async () => {
    const isCurrent = loadCollectionsGuard();
    if (!user) return;
    setCollectionsLoading(true);
    try {
      const [bestsRes, bookmarksRes, spotsRes, clipRes, libRes] = await Promise.allSettled([
        apiJson<ArcadeUserBestsResponse>('/api/arcade/bests'),
        apiJson<UserBookmarksResponse>('/api/account/bookmarks'),
        apiJson<UserSkySpotsResponse>('/api/account/sky-spots'),
        apiJson<{ drops: ClipboardMineDrop[] }>('/api/clipboard/mine'),
        fetchCachedJson<Library>('/api/library'),
      ]);

      if (!isCurrent()) return;
      if (bestsRes.status === 'fulfilled' && bestsRes.value?.bests) {
        setArcadeBests(bestsRes.value.bests);
      }
      if (bookmarksRes.status === 'fulfilled' && Array.isArray(bookmarksRes.value?.bookmarks)) {
        setBookmarks(bookmarksRes.value.bookmarks);
      }
      if (spotsRes.status === 'fulfilled' && Array.isArray(spotsRes.value?.spots)) {
        setSkySpots(spotsRes.value.spots);
      }
      if (clipRes.status === 'fulfilled' && Array.isArray(clipRes.value?.drops)) {
        setClipboardDrops(clipRes.value.drops);
      }
      if (libRes.status === 'fulfilled' && libRes.value) {
        setLibrary(libRes.value);
      }
    } finally {
      if (isCurrent()) {
        setCollectionsLoading(false);
      }
    }
  }, [user]);

  const handleToggleBookmark = async (item: UserBookmarkItem) => {
    setFeedback(null);
    try {
      const res = await apiJson<{ bookmarked: boolean; bookmarks: UserBookmarkItem[] }>(
        '/api/account/bookmarks/toggle',
        {
          method: 'POST',
          json: { kind: item.kind, targetId: item.targetId },
        },
      );
      setBookmarks(Array.isArray(res.bookmarks) ? res.bookmarks : []);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '更新收藏状态失败',
      });
    }
  };

  const handleDeleteSkySpot = async (spotId: string) => {
    setFeedback(null);
    try {
      await apiJson(`/api/account/sky-spots/${encodeURIComponent(spotId)}`, {
        method: 'DELETE',
      });
      setSkySpots((prev) => prev.filter((s) => s.id !== spotId));
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '删除观星点失败',
      });
    }
  };

  const handleDestroyClipboard = async (code: string) => {
    setFeedback(null);
    try {
      await apiJson(`/api/clipboard/${encodeURIComponent(code)}`, {
        method: 'DELETE',
      });
      setClipboardDrops((prev) => prev.filter((d) => d.code !== code));
      setFeedback({ kind: 'ok', text: `闪传口令 ${code} 已销毁` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '销毁闪传记录失败',
      });
    }
  };

  return {
    collectionsLoading,
    arcadeBests,
    bookmarks,
    skySpots,
    clipboardDrops,
    library,
    loadCollections,
    handleToggleBookmark,
    handleDeleteSkySpot,
    handleDestroyClipboard,
  };
}
