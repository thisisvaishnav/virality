import { describe, expect, it } from "vitest";
import {
  clearPendingAuthIntent,
  clearStoredPendingSource,
  readPendingAuthIntent,
  readPendingSourceFromContext,
  readStoredPendingSource,
  savePendingAuthIntent,
  savePendingSource,
  type StorageLike
} from "../../src/client/lib/pending-source.js";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    }
  };
}

describe("Client pending source and intent storage", () => {
  it("persists pendingSource to both localStorage and sessionStorage for cross-tab verification and clears both", () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    const storages = { local, session };

    const pending = {
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      meta: {
        videoId: "dQw4w9WgXcQ",
        title: "Test Video",
        durationSec: 480,
        requiredMinutes: 8
      }
    };

    savePendingSource(pending, storages);

    // Simulates a new tab where sessionStorage is empty but localStorage is shared
    const newTabStorages = { local, session: createMemoryStorage() };
    expect(readStoredPendingSource(newTabStorages)).toEqual(pending);

    // Clearing clears both localStorage and sessionStorage
    clearStoredPendingSource(storages);
    expect(readStoredPendingSource(storages)).toBeNull();
    expect(readStoredPendingSource({ local, session: createMemoryStorage() })).toBeNull();
  });

  it("persists and clears manual upload intent across redirects", () => {
    const storages = {
      local: createMemoryStorage(),
      session: createMemoryStorage()
    };

    expect(readPendingAuthIntent(storages)).toBeNull();
    savePendingAuthIntent("upload", storages);
    expect(readPendingAuthIntent({ local: storages.local, session: createMemoryStorage() })).toBe(
      "upload"
    );

    clearPendingAuthIntent(storages);
    expect(readPendingAuthIntent(storages)).toBeNull();
  });

  it("merges URL query parameters with stored pendingSource metadata", () => {
    const storages = {
      local: createMemoryStorage(),
      session: createMemoryStorage()
    };
    savePendingSource(
      {
        url: "https://www.youtube.com/watch?v=abc12345678",
        meta: {
          videoId: "abc12345678",
          title: "Stored Title",
          thumbnailUrl: "https://img.youtube.com/vi/abc12345678/hqdefault.jpg",
          durationSec: 300,
          requiredMinutes: 5
        }
      },
      storages
    );

    const merged = readPendingSourceFromContext(
      "?source=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc12345678",
      storages
    );
    expect(merged).toEqual({
      url: "https://www.youtube.com/watch?v=abc12345678",
      meta: {
        videoId: "abc12345678",
        title: "Stored Title",
        thumbnailUrl: "https://img.youtube.com/vi/abc12345678/hqdefault.jpg",
        durationSec: 300,
        requiredMinutes: 5
      }
    });
  });
});
