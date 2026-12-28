import { ExecutorSelect } from "../../shared/components/ExecutorSelect";
import { ForgeButton, ForgeCheckbox, ForgeForm, ForgeInput, ForgeTextarea } from "@forge/ui";
import type { getMessages } from "../../i18n";
import { readExecutorOptionValue, type ExecutorOption } from "../settings";
import type { EditableDecompositionItem } from "./planning";

export function DecompositionEditor({
  t, busy, defaultLocalCliPreset, executorOptions, summary, items,
  onChangeSummary, onChangeItems, onSave
}: {
  t: ReturnType<typeof getMessages>;
  busy: boolean;
  defaultLocalCliPreset: string;
  executorOptions: ExecutorOption[];
  summary: string;
  items: EditableDecompositionItem[];
  onChangeSummary: (value: string) => void;
  onChangeItems: (items: EditableDecompositionItem[]) => void;
  onSave: () => void;
}) {
  function updateItem(index: number, change: Partial<EditableDecompositionItem>) {
    onChangeItems(items.map((item, i) => i === index ? { ...item, ...change } : item));
  }

  function addItem() {
    const template = items[items.length - 1];
    const fallbackOption = executorOptions[0];
    const usedIds = new Set(items.map((entry) => entry.id));
    let seq = items.length + 1;
    while (usedIds.has(`item_${seq}`)) seq += 1;
    const nextItem: EditableDecompositionItem = {
      id: `item_${seq}`,
      title: "",
      body: "",
      dependsOn: template ? [template.id] : [],
      modelConfigId: template ? template.modelConfigId : fallbackOption?.modelConfigId ?? undefined,
      localCliPreset: template ? template.localCliPreset : fallbackOption?.localCliPreset,
      executorType:
        template?.executorType ??
        (fallbackOption
          ? readExecutorOptionValue(fallbackOption.value, executorOptions).executorType
          : "model-api"),
      executorLabel:
        template?.executorLabel ??
        fallbackOption?.label ??
        t.workspace.modelApiExecutorLabel
    };
    onChangeItems([...items, nextItem]);
  }

  function removeItem(index: number) {
    if (items.length <= 1) return;
    const removedId = items[index]?.id;
    onChangeItems(
      items
        .filter((_, i) => i !== index)
        .map((entry) =>
          removedId
            ? {
                ...entry,
                dependsOn: entry.dependsOn.filter((id) => id !== removedId),
                orderOnly: entry.orderOnly?.filter((id) => id !== removedId)
              }
            : entry
        )
    );
  }

  return (
    <ForgeForm
      className="decomposition-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="decomposition-editor-header">
        <div>
          <strong>{t.workspace.decompositionResultTitle}</strong>
          <span>{t.workspace.decompositionResultHelp}</span>
        </div>
        <ForgeButton variant="secondary" disabled={busy} type="submit">
          {t.workspace.saveDecompositionResult}
        </ForgeButton>
      </div>
      <label className="decomposition-summary-field">
        {t.workspace.decompositionSummaryLabel}
        <ForgeTextarea
          onChange={(event) => onChangeSummary(event.target.value)}
          disabled={busy}
          rows={2}
          value={summary}
        />
      </label>
      <div className="decomposition-item-list">
        {items.map((item, index) => (
          <fieldset disabled={busy} className="decomposition-item-editor" key={item.id || index}>
            <legend>
              {t.workspace.decompositionItemLabel} {index + 1}
            </legend>
            {items.length > 1 ? (
              <div className="decomposition-item-toolbar">
                <ForgeButton
                  disabled={busy}
                  onClick={() => removeItem(index)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t.workspace.removeDecompositionItem}
                </ForgeButton>
              </div>
            ) : null}
            <label className="decomposition-item-title-field">
              {t.workspace.decompositionItemTitleLabel}
              <ForgeInput
                minLength={1}
                onChange={(event) => updateItem(index, { title: event.target.value })}
                required
                value={item.title}
              />
            </label>
            <label className="decomposition-item-body-field">
              {t.workspace.decompositionItemBodyLabel}
              <ForgeTextarea
                minLength={1}
                onChange={(event) => updateItem(index, { body: event.target.value })}
                required
                rows={3}
                value={item.body}
              />
            </label>
            {items.length > 1 && (
              <div
                className="decomposition-item-dependency-field"
                role="group"
                aria-label={t.workspace.decompositionItemDependenciesLabel}
              >
                <span className="decomposition-field-label">
                  {t.workspace.decompositionItemDependenciesLabel}
                </span>
                <div className="decomposition-dep-chips">
                  {items
                    .filter((candidate) => candidate.id !== item.id)
                    .map((candidate) => {
                      const checked = item.dependsOn.includes(candidate.id);
                      const candidateIndex = items.indexOf(candidate);
                      return (
                        <label
                          key={candidate.id}
                          className={`decomposition-dep-chip${checked ? " is-checked" : ""}`}
                        >
                          <ForgeCheckbox
                            checked={checked}
                            disabled={busy}
                            onChange={(event) => {
                              const nextChecked = event.target.checked;
                              const dependsOn = nextChecked
                                ? [...item.dependsOn, candidate.id]
                                : item.dependsOn.filter((id) => id !== candidate.id);
                              updateItem(index, {
                                dependsOn,
                                orderOnly: item.orderOnly?.filter((id) =>
                                  dependsOn.includes(id)
                                )
                              });
                            }}
                          />
                          <span>
                            {candidate.title.trim() ||
                              `${t.workspace.decompositionItemLabel} ${candidateIndex + 1}`}
                            {item.orderOnly?.includes(candidate.id)
                              ? t.workspace.orderOnlySuffix
                              : ""}
                          </span>
                        </label>
                      );
                    })}
                </div>
                <span className="form-helper">
                  {t.workspace.decompositionItemDependenciesHelp}
                </span>
              </div>
            )}
            <label className="decomposition-item-executor-field">
              {t.workspace.executorLabel}
              <ExecutorSelect options={executorOptions}
                emptyLabel={t.settings.modelMissing}
                onChange={(event) => {
                  const value = event.target.value;
                  const selected = executorOptions.find((option) => option.value === value);
                  updateItem(index, {
                    modelConfigId: selected?.modelConfigId ?? undefined,
                    localCliPreset: selected?.localCliPreset,
                    executorLabel: selected?.label ?? t.workspace.modelApiExecutorLabel,
                    executorType: readExecutorOptionValue(value, executorOptions).executorType
                  });
                }}
                value={
                  item.modelConfigId ? "model-config:" + item.modelConfigId :
                  executorOptions.find(option => option.label === item.executorLabel)?.value ??
                  executorOptions.find(
                    option =>
                      option.executorType === item.executorType &&
                      (item.executorType !== "local-cli" ||
                        !defaultLocalCliPreset ||
                        option.localCliPreset === defaultLocalCliPreset)
                  )?.value ??
                  executorOptions.find(option => option.executorType === item.executorType)?.value ??
                  ""
                }
              />
            </label>
          </fieldset>
        ))}
        <div className="decomposition-add-row">
          <ForgeButton
            disabled={busy}
            onClick={addItem}
            size="sm"
            type="button"
            variant="secondary"
          >
            + {t.workspace.addDecompositionItem}
          </ForgeButton>
        </div>
      </div>
    </ForgeForm>
  );
}
