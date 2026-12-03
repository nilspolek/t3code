import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, WorkflowSummary } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkflowChip } from "./WorkflowRunFeed";
import {
  buildPayloadFromFields,
  extractWorkflowPayloadFields,
  fieldsFromJsonText,
  generateRunKey,
  initialFieldValues,
  jsonTextFromFields,
  type WorkflowPayloadField,
} from "./startWorkflow.logic";

type EditorMode = "form" | "json";
const CUSTOM_PROJECT_SENTINEL = "__custom_project__";
const UNSET_SENTINEL = "__unset__";

export function StartWorkflowDialog({
  open,
  onOpenChange,
  environmentId,
  workflows,
  initialWorkflow,
  onStarted,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly workflows: ReadonlyArray<WorkflowSummary>;
  readonly initialWorkflow?: string | null;
  readonly onStarted: (runId: string) => void;
}) {
  const defaultWorkflow =
    workflows.find((candidate) => candidate.name === initialWorkflow)?.name ??
    workflows[0]?.name ??
    "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        {open && workflows.length > 0 ? (
          <StartWorkflowForm
            key={`${environmentId}:${defaultWorkflow}`}
            environmentId={environmentId}
            workflows={workflows}
            defaultWorkflow={defaultWorkflow}
            onStarted={(runId) => {
              onOpenChange(false);
              onStarted(runId);
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function StartWorkflowForm({
  environmentId,
  workflows,
  defaultWorkflow,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflows: ReadonlyArray<WorkflowSummary>;
  readonly defaultWorkflow: string;
  readonly onStarted: (runId: string) => void;
}) {
  const gt = useGT();
  const idPrefix = useId();
  const allProjects = useProjects();
  const projects = allProjects.filter(
    (project) =>
      project.environmentId === environmentId && !project.archivedAt && !project.isScratch,
  );
  const defaultProjectRoot = projects[0]?.workspaceRoot;

  const [selectedName, setSelectedName] = useState(defaultWorkflow);
  const selected = workflows.find((candidate) => candidate.name === selectedName) ?? workflows[0];
  const fields = extractWorkflowPayloadFields(selected?.payloadSchema);
  const hasFormFields = fields !== null && fields.length > 0;

  const [runKey, setRunKey] = useState(() => generateRunKey(defaultWorkflow));
  const [mode, setMode] = useState<EditorMode>(() => (hasFormFields ? "form" : "json"));
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() =>
    fields === null ? {} : initialFieldValues(fields, defaultProjectRoot),
  );
  const [jsonText, setJsonText] = useState(() =>
    fields === null
      ? "{}"
      : jsonTextFromFields(fields, initialFieldValues(fields, defaultProjectRoot)),
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const startCommand = useAtomCommand(serverEnvironment.startWorkflow, {
    label: "workflow start",
  });

  if (selected === undefined) return null;

  const effectiveMode: EditorMode = hasFormFields ? mode : "json";

  const handleWorkflowChange = (nextName: string) => {
    setSelectedName(nextName);
    setRunKey(generateRunKey(nextName));
    setError(null);
    const nextSummary = workflows.find((candidate) => candidate.name === nextName);
    const nextFields = extractWorkflowPayloadFields(nextSummary?.payloadSchema);
    const nextValues =
      nextFields === null ? {} : initialFieldValues(nextFields, defaultProjectRoot);
    setFieldValues(nextValues);
    setJsonText(nextFields === null ? "{}" : jsonTextFromFields(nextFields, nextValues));
    setMode(nextFields !== null && nextFields.length > 0 ? "form" : "json");
  };

  const handleModeChange = (nextMode: EditorMode) => {
    if (nextMode === effectiveMode) return;
    setError(null);
    if (nextMode === "json" && fields !== null) {
      setJsonText(jsonTextFromFields(fields, fieldValues));
      setMode("json");
      return;
    }
    if (nextMode === "form" && fields !== null) {
      const synced = fieldsFromJsonText(fields, jsonText);
      if (synced === null) {
        setError(gt`Fix the JSON object before switching back to Form view.`);
        return;
      }
      setFieldValues(synced);
      setMode("form");
    }
  };

  const setField = (name: string, value: string) => {
    setFieldValues((current) => ({ ...current, [name]: value }));
    if (error !== null) setError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const trimmedKey = runKey.trim();
    if (trimmedKey.length === 0) {
      setError(gt`Enter a run key to identify this run.`);
      return;
    }

    let payloadValue: Schema.Json;
    if (effectiveMode === "form" && fields !== null) {
      const built = buildPayloadFromFields(fields, fieldValues);
      if (!built.ok) {
        setError(
          built.reason === "required"
            ? gt`${{ field: built.field }} is required.`
            : built.reason === "boolean"
              ? gt`${{ field: built.field }} must be true or false.`
              : built.reason === "number"
                ? gt`${{ field: built.field }} must be a finite number.`
                : gt`${{ field: built.field }} must be valid JSON.`,
        );
        return;
      }
      payloadValue = built.value;
    } else {
      const trimmedJson = jsonText.trim();
      if (trimmedJson.length === 0) {
        payloadValue = {};
      } else {
        try {
          payloadValue = JSON.parse(trimmedJson) as Schema.Json;
        } catch (parseError) {
          setError(
            parseError instanceof Error
              ? gt`Invalid JSON payload: ${{ message: parseError.message }}`
              : gt`Invalid JSON payload.`,
          );
          return;
        }
      }
    }

    setSubmitting(true);
    setError(null);
    const result = await startCommand({
      environmentId,
      input: {
        workflow: selected.name,
        key: trimmedKey,
        input: payloadValue,
      },
    });
    setSubmitting(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(String(squashAtomCommandFailure(result)));
      }
      return;
    }
    onStarted(result.value.runId);
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-1 flex-col">
      <DialogHeader>
        <DialogTitle>
          <T>Start workflow</T>
        </DialogTitle>
        <DialogDescription>
          <T>Launch a new durable workflow run with an idempotency key and payload.</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {/* Fieldsets default to min-width: min-content, which lets one wide control widen the form past the dialog. */}
        <fieldset disabled={submitting} className="min-w-0 space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-workflow`}>
              <T>Workflow</T>
            </Label>
            <Select
              value={selected.name}
              onValueChange={(value) => {
                if (value !== null) handleWorkflowChange(value);
              }}
            >
              <SelectTrigger id={`${idPrefix}-workflow`} size="sm">
                <SelectValue>
                  <span className="flex items-center gap-2">
                    <WorkflowChip name={selected.name} />
                    <span>{selected.name}</span>
                    <span className="text-xs text-muted-foreground">v{selected.version}</span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {workflows.map((candidate) => (
                  <SelectItem key={candidate.name} value={candidate.name}>
                    <span className="flex items-center gap-2">
                      <WorkflowChip name={candidate.name} />
                      <span>{candidate.name}</span>
                      <span className="text-xs text-muted-foreground">v{candidate.version}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {selected.triggers.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Triggers: <Var>{selected.triggers.join(", ")}</Var>
                </T>
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-key`}>
              <T>Run key</T>
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id={`${idPrefix}-key`}
                size="sm"
                value={runKey}
                onChange={(event) => {
                  setRunKey(event.target.value);
                  if (error !== null) setError(null);
                }}
                placeholder={gt`e.g. dok-123`}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                onClick={() => setRunKey(generateRunKey(selected.name))}
                aria-label={gt`Generate new run key`}
              >
                <RefreshCwIcon />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Identifies this run across retries. Reusing a key opens the existing run.</T>
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={effectiveMode === "json" ? `${idPrefix}-json` : undefined}>
                <T>Payload</T>
              </Label>
              {hasFormFields ? (
                <ToggleGroup
                  size="sm"
                  aria-label={gt`Payload editor mode`}
                  value={[effectiveMode]}
                  onValueChange={(next) => {
                    const picked = next[0];
                    if (picked === "form" || picked === "json") handleModeChange(picked);
                  }}
                >
                  <Toggle value="form">
                    <T>Form</T>
                  </Toggle>
                  <Toggle value="json">
                    <T>JSON</T>
                  </Toggle>
                </ToggleGroup>
              ) : null}
            </div>

            {effectiveMode === "form" && fields !== null ? (
              <div className="space-y-3">
                {fields.map((field) => (
                  <PayloadFieldControl
                    key={field.name}
                    id={`${idPrefix}-field-${field.name}`}
                    field={field}
                    value={fieldValues[field.name] ?? ""}
                    projects={projects}
                    onChange={(value) => setField(field.name, value)}
                  />
                ))}
              </div>
            ) : (
              <Textarea
                id={`${idPrefix}-json`}
                rows={8}
                className="max-h-64 overflow-y-auto"
                value={jsonText}
                onChange={(event) => {
                  setJsonText(event.target.value);
                  if (error !== null) setError(null);
                }}
                placeholder="{}"
              />
            )}
          </div>

          {error !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose
          render={<Button type="button" variant="outline" size="sm" disabled={submitting} />}
        >
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" size="sm" disabled={submitting || runKey.trim().length === 0}>
          {submitting ? <T>Starting…</T> : <T>Start workflow</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PayloadFieldControl({
  id,
  field,
  value,
  projects,
  onChange,
}: {
  readonly id: string;
  readonly field: WorkflowPayloadField;
  readonly value: string;
  readonly projects: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const [customProjectMode, setCustomProjectMode] = useState(false);

  const label = (
    <Label className="flex items-baseline justify-between" htmlFor={id}>
      <span>{field.name}</span>
      {!field.required ? (
        <span className="font-normal text-2xs text-muted-foreground/80">
          <T>optional</T>
        </span>
      ) : null}
    </Label>
  );

  if (field.kind === "project" && projects.length > 0) {
    const matched = projects.find((project) => project.workspaceRoot === value);
    const showCustomInput = customProjectMode || (value.length > 0 && matched === undefined);
    const selectValue = showCustomInput
      ? CUSTOM_PROJECT_SENTINEL
      : matched !== undefined
        ? matched.workspaceRoot
        : UNSET_SENTINEL;

    return (
      <div className="space-y-1.5">
        {label}
        <Select
          value={selectValue}
          onValueChange={(picked) => {
            if (picked === null) return;
            if (picked === CUSTOM_PROJECT_SENTINEL) {
              setCustomProjectMode(true);
              return;
            }
            setCustomProjectMode(false);
            onChange(picked === UNSET_SENTINEL ? "" : picked);
          }}
        >
          <SelectTrigger id={id} size="sm">
            <SelectValue>
              {selectValue === CUSTOM_PROJECT_SENTINEL ? (
                <T>Custom path…</T>
              ) : matched !== undefined ? (
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{matched.title}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {matched.workspaceRoot}
                  </span>
                </span>
              ) : (
                <span className="text-muted-foreground">
                  <T>Select a project…</T>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {!field.required ? (
              <SelectItem value={UNSET_SENTINEL}>
                <span className="text-muted-foreground">
                  <T>Not set</T>
                </span>
              </SelectItem>
            ) : null}
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.workspaceRoot}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{project.title}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {project.workspaceRoot}
                  </span>
                </span>
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_PROJECT_SENTINEL}>
              <T>Custom path…</T>
            </SelectItem>
          </SelectPopup>
        </Select>
        {showCustomInput ? (
          <Input
            size="sm"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={gt`/path/to/project`}
          />
        ) : null}
      </div>
    );
  }

  if (field.kind === "boolean") {
    const selectValue = value === "true" || value === "false" ? value : UNSET_SENTINEL;
    return (
      <div className="space-y-1.5">
        {label}
        <Select
          value={selectValue}
          onValueChange={(picked) => {
            if (picked === null) return;
            onChange(picked === UNSET_SENTINEL ? "" : picked);
          }}
        >
          <SelectTrigger id={id} size="sm">
            <SelectValue>
              {selectValue === UNSET_SENTINEL ? (
                <span className="text-muted-foreground">
                  <T>Not set</T>
                </span>
              ) : (
                selectValue
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {!field.required ? (
              <SelectItem value={UNSET_SENTINEL}>
                <span className="text-muted-foreground">
                  <T>Not set</T>
                </span>
              </SelectItem>
            ) : null}
            <SelectItem value="true">true</SelectItem>
            <SelectItem value="false">false</SelectItem>
          </SelectPopup>
        </Select>
      </div>
    );
  }

  if (field.kind === "enum" && field.enumValues && field.enumValues.length > 0) {
    const selectValue = value.length > 0 ? value : UNSET_SENTINEL;
    return (
      <div className="space-y-1.5">
        {label}
        <Select
          value={selectValue}
          onValueChange={(picked) => {
            if (picked === null) return;
            onChange(picked === UNSET_SENTINEL ? "" : picked);
          }}
        >
          <SelectTrigger id={id} size="sm">
            <SelectValue>
              {selectValue === UNSET_SENTINEL ? (
                <span className="text-muted-foreground">
                  <T>Not set</T>
                </span>
              ) : (
                selectValue
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {!field.required ? (
              <SelectItem value={UNSET_SENTINEL}>
                <span className="text-muted-foreground">
                  <T>Not set</T>
                </span>
              </SelectItem>
            ) : null}
            {field.enumValues.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    );
  }

  if (field.kind === "multiline") {
    return (
      <div className="space-y-1.5">
        {label}
        <Textarea
          id={id}
          rows={5}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.description ?? ""}
        />
      </div>
    );
  }

  if (field.kind === "json") {
    return (
      <div className="space-y-1.5">
        {label}
        <Textarea
          id={id}
          rows={3}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="{}"
        />
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {label}
      <Input
        id={id}
        size="sm"
        type={field.kind === "number" ? "number" : "text"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={field.description ?? ""}
      />
    </div>
  );
}
