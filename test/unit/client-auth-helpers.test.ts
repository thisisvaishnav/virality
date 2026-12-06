import { describe, expect, it } from "vitest";
import {
  buildRequestHeaders,
  parseAuthCallbackParams,
  readActiveWorkspacePreference,
  resolvePostAuthRedirect,
  saveActiveWorkspacePreference
} from "../../src/client/lib/auth-helpers.js";
import type { StorageLike } from "../../src/client/lib/pending-source.js";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    }
  };
}

describe("Client auth helpers", () => {
  it("parses PKCE code, recovery type, and OAuth error parameters from search and hash", () => {
    expect(parseAuthCallbackParams("?code=abc-123&type=signup", "")).toEqual({
      code: "abc-123",
      type: "signup",
      errorMessage: null
    });

    expect(parseAuthCallbackParams("", "#access_token=tok&type=recovery")).toEqual({
      code: null,
      type: "recovery",
      errorMessage: null
    });

    expect(
      parseAuthCallbackParams("?error=access_denied&error_description=User+denied+access", "")
    ).toEqual({
      code: null,
      type: null,
      errorMessage: "User denied access"
    });

    expect(parseAuthCallbackParams("", "#error=server_error")).toEqual({
      code: null,
      type: null,
      errorMessage: "server_error"
    });
  });

  it("resolves post-auth redirect routes for recovery, pendingSource, upload intent, and default", () => {
    expect(
      resolvePostAuthRedirect({
        isRecovery: true,
        bootstrapRedirectTo: "/app/configure",
        pendingSource: { url: "https://youtu.be/abc", meta: null },
        pendingIntent: null
      })
    ).toBe("/reset-password");

    expect(
      resolvePostAuthRedirect({
        bootstrapRedirectTo: "/app/configure",
        pendingSource: null,
        pendingIntent: null
      })
    ).toBe("/app/configure");

    expect(
      resolvePostAuthRedirect({
        bootstrapRedirectTo: "/app",
        pendingSource: { url: "https://youtu.be/abc", meta: null },
        pendingIntent: null
      })
    ).toBe("/app/configure");

    expect(
      resolvePostAuthRedirect({
        bootstrapRedirectTo: "/app",
        pendingSource: null,
        pendingIntent: "upload"
      })
    ).toBe("/app/configure");

    expect(
      resolvePostAuthRedirect({
        bootstrapRedirectTo: "/app",
        pendingSource: null,
        pendingIntent: null
      })
    ).toBe("/app");
  });

  it("stores and reads active workspace preference isolated per actor key", () => {
    const storage = createMemoryStorage();
    saveActiveWorkspacePreference("auth-owner-1", "ws-2", storage);
    saveActiveWorkspacePreference("auth-member-1", "ws-3", storage);

    expect(readActiveWorkspacePreference("auth-owner-1", storage)).toBe("ws-2");
    expect(readActiveWorkspacePreference("auth-member-1", storage)).toBe("ws-3");
    expect(readActiveWorkspacePreference("auth-other", storage)).toBeNull();
  });

  it("builds authorized headers with Bearer token, x-device-id, and JSON content-type without overriding FormData or explicit headers", () => {
    const jsonHeaders = buildRequestHeaders(undefined, {
      accessToken: "jwt-token-123",
      deviceId: "device-xyz",
      hasBody: true,
      isFormData: false
    });
    expect(jsonHeaders.get("authorization")).toBe("Bearer jwt-token-123");
    expect(jsonHeaders.get("x-device-id")).toBe("device-xyz");
    expect(jsonHeaders.get("content-type")).toBe("application/json");

    const uploadHeaders = buildRequestHeaders(
      { authorization: "Bearer custom-override" },
      {
        accessToken: "jwt-token-123",
        deviceId: "device-xyz",
        hasBody: true,
        isFormData: true
      }
    );
    expect(uploadHeaders.get("authorization")).toBe("Bearer custom-override");
    expect(uploadHeaders.get("x-device-id")).toBe("device-xyz");
    expect(uploadHeaders.get("content-type")).toBeNull();
  });
});
