import type {
  AuthSessionDto,
  PendingSourceMeta,
  SignupResultDto,
  VerifyEmailResultDto,
  WorkspaceDto
} from "../../shared/types.js";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers
    }
  });

  if (!res.ok) {
    let code = "HTTP_ERROR";
    let message = `Request failed (${res.status})`;
    try {
      const payload = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload.error?.code) {
        code = payload.error.code;
      }
      if (payload.error?.message) {
        message = payload.error.message;
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiClientError(res.status, code, message);
  }

  return (await res.json()) as T;
}

export const api = {
  signup(input: {
    email: string;
    password: string;
    pendingSourceUrl?: string;
    pendingSourceMeta?: PendingSourceMeta;
  }): Promise<SignupResultDto> {
    return requestJson<SignupResultDto>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  verifyEmail(token: string): Promise<VerifyEmailResultDto> {
    return requestJson<VerifyEmailResultDto>("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token })
    });
  },

  login(input: { email: string; password: string }): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(input)
    });
  },

  logout(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/auth/logout", {
      method: "POST"
    });
  },

  getMe(): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/me");
  },

  switchWorkspace(workspaceId: string): Promise<AuthSessionDto> {
    return requestJson<AuthSessionDto>("/api/auth/active-workspace", {
      method: "POST",
      body: JSON.stringify({ workspaceId })
    });
  },

  clearPendingSource(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>("/api/auth/pending-source", {
      method: "DELETE"
    });
  },

  listWorkspaces(): Promise<{ workspaces: WorkspaceDto[]; activeWorkspaceId: string }> {
    return requestJson<{ workspaces: WorkspaceDto[]; activeWorkspaceId: string }>(
      "/api/workspaces"
    );
  }
};
