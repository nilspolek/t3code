import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("starts a workflow from the Workflows page using its payload schema form", async () => {
  await page.viewport(1400, 900);
  const startedPayloads: Array<unknown> = [];
  using _environment = installFakeEnvironment([], {
    settings: { workflowsEnabled: true },
  });
  using _runs = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({
      workflows: [
        {
          name: "ticket-delivery",
          version: 1,
          triggers: [],
          payloadSchema: {
            type: "object",
            properties: {
              project: { type: "string" },
              ticketId: { type: "string" },
              ticket: { type: "string" },
            },
            required: ["project", "ticketId", "ticket"],
          },
        },
      ],
      runs: [],
      questions: [],
    }),
  );
  using _start = answerRpc(WS_METHODS.workflowsStart, (input) =>
    Effect.sync(() => {
      startedPayloads.push(input);
      return { runId: "run-new-1" };
    }),
  );
  using _detail = answerRpc(WS_METHODS.workflowsGet, () =>
    Effect.succeed({
      run: {
        runId: "run-new-1",
        workflow: "ticket-delivery",
        version: 1,
        title: "DOK-123",
        status: "running",
        detail: null,
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: "2026-12-03T14:00:00.000Z",
        updatedAt: "2026-12-03T14:00:00.000Z",
        endedAt: null,
      },
      steps: [],
      references: [],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/workflows"] }));
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect
    .element(screen.getByRole("button", { name: "Start workflow" }).first())
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Start workflow" }).first());

  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();

  const keyInput = dialog.getByRole("textbox", { name: /^Run key/i });
  await userEvent.clear(keyInput);
  await userEvent.type(keyInput, "dok-123");
  await expect.element(dialog.getByRole("combobox", { name: /^project/i })).toBeVisible();
  await userEvent.type(dialog.getByRole("textbox", { name: /^ticketId/i }), "DOK-123");
  await userEvent.type(
    dialog.getByRole("textbox", { name: /^ticket \*/i }),
    "Add UI button to start workflows",
  );

  await userEvent.click(dialog.getByRole("button", { name: "Start workflow" }));

  await expect.element(dialog).not.toBeInTheDocument();
  expect(startedPayloads).toEqual([
    {
      workflow: "ticket-delivery",
      key: "dok-123",
      input: {
        project: "/workspace/render",
        ticketId: "DOK-123",
        ticket: "Add UI button to start workflows",
      },
    },
  ]);
  expect(router.state.location.search).toMatchObject({ run: "run-new-1" });
});
