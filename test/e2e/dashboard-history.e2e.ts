import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import {
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer,
  upgradeToProViaApi
} from "./harness.js";

export async function runDashboardHistoryE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await signupAndVerifyOwner(page, server.baseUrl, "dashboard-history@example.com");
    await upgradeToProViaApi(page, server.baseUrl);
    const workspaceId = await page.getByTestId("workspace-switcher").getAttribute("data-workspace-id");
    assert.ok(workspaceId);
    const response = await page.request.post(server.baseUrl + "/api/workspaces", {
      headers: await getBearerHeaders(page),
      data: { name: "Empty QA Workspace", activate: false }
    });
    assert.ok(response.ok());
    await verifyDashboardHistoryRecovery(page, server.baseUrl, workspaceId);
  } finally {
    await context.close();
    await server.close();
  }
}

async function verifyDashboardHistoryRecovery(page: Page, baseUrl: string, defaultWorkspaceId: string): Promise<void> {
  let failBoard = true;
  let releaseInitialBoard: () => void = () => {};
  let heldInitialBoard = false;
  const initialBoardGate = new Promise<void>((resolve) => { releaseInitialBoard = resolve; });
  let failProjects = true;
  let failJobs = true;
  const reads = /\/api\/(board|projects|jobs)\?workspaceId=/;
  const routeRead: Parameters<Page["route"]>[1] = async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/board" && !heldInitialBoard) {
      heldInitialBoard = true;
      await initialBoardGate;
    }
    const fail = path === "/api/board" ? failBoard
      : path === "/api/projects" ? failProjects : failJobs;
    if (route.request().method() === "GET" && fail) {
      await route.fulfill({ status: 503, json: { message: "Injected service outage" } });
    } else {
      await route.continue();
    }
  };
  await page.route(reads, routeRead);

  try {
    await page.goto(baseUrl + "/dashboard");
    const history = page.getByRole("region", { name: "Recent projects" });
    const retry = history.getByRole("button", { name: "Retry" });
    const empty = history.getByText("No projects yet in this workspace.");
    const alert = history.getByRole("alert");

    await history.getByRole("status").getByText("Loading recent projects…").waitFor();
    assert.equal(await empty.count(), 0);
    releaseInitialBoard();
    await alert.getByText(/Couldn’t load recent projects or the processing queue/).waitFor();
    assert.equal(await empty.count(), 0, "A failed project read must not look like an empty workspace");
    assert.ok(await page.getByRole("button", { name: "Continue" }).isEnabled());

    // The individual endpoints recover even though the aggregate endpoint is still down.
    failProjects = false;
    failJobs = false;
    await retry.click();
    await empty.waitFor();
    assert.equal(await alert.count(), 0);

    const headers = await getBearerHeaders(page);
    async function createProject(videoId: string): Promise<string> {
      const response = await page.request.post(baseUrl + "/api/sources/youtube", {
        headers, data: { url: "https://www.youtube.com/watch?v=" + videoId }
      });
      assert.equal(response.status(), 201);
      const body = await response.json() as { project: { id: string } };
      return body.project.id;
    }
    const firstId = await createProject("dQw4w9WgXcQ");
    const secondId = await createProject("jNQXAC9IVRw");
    await page.reload();
    const retained = page.getByTestId("dashboard-recent-project-" + secondId);
    await retained.waitFor();

    // A mutation triggers a refresh without remounting the Dashboard.
    failProjects = true;
    await page.getByTestId("dashboard-delete-project-" + firstId).click();
    await page.getByTestId("confirm-delete-btn").click();
    await alert.getByText(/Couldn’t load recent projects/).waitFor();
    await alert.getByText("Showing the last loaded projects.").waitFor();
    assert.ok(await retained.isVisible());
    assert.equal(await page.getByTestId("dashboard-recent-project-" + firstId).count(), 0);

    // Switch while an older workspace's read is still pending.
    const heldReadUrl = new RegExp("/api/board\\?workspaceId=" + defaultWorkspaceId + "$");
    let releaseOldRequest: () => void = () => {};
    const hold = new Promise<void>((resolve) => { releaseOldRequest = resolve; });
    await page.route(heldReadUrl, async (route) => {
      await hold;
      await route.continue();
    }, { times: 1 });
    failProjects = false;
    failJobs = false;
    const oldRequest = page.waitForRequest((request) => heldReadUrl.test(request.url()));
    const oldResponse = page.waitForResponse((response) => heldReadUrl.test(response.url()));
    // Keep the promise handled even if the earlier switch assertions fail.
    void oldResponse.catch(() => {});
    try {
      await retry.click();
      await oldRequest;
      await page.getByRole("button", { name: /Change workspace/ }).click();
      await page.getByRole("group", { name: "Choose a workspace" }).getByRole("button", { name: "Empty QA Workspace", exact: true }).click();
      await page.getByRole("button", { name: "Change workspace. Current: Empty QA Workspace" }).waitFor();
      await empty.waitFor();
      assert.equal(await retained.count(), 0);
    } finally {
      releaseOldRequest();
    }
    const response = await oldResponse;
    await response.finished();
    await page.waitForFunction(() => document.querySelector('[data-testid="dashboard-recent-history"]')?.getAttribute("aria-busy") === "false");
    assert.ok(await empty.isVisible());
    assert.equal(await retained.count(), 0);
  } finally {
    releaseInitialBoard();
    await page.unroute(reads, routeRead);
  }
}
