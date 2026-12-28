import { codexAutomationSandboxes, type CodexAutomationSandbox, type CodexSandbox } from "@forge/core";
import { ForgeSelect } from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";

type Props = {
  locale: Locale;
  sandbox: CodexAutomationSandbox;
  onSandboxChange: (value: CodexAutomationSandbox) => void;
};

export function SavedAutomationPermissions({ locale, sandbox }: { locale: Locale; sandbox?: CodexSandbox }) {
  if (!sandbox) return null;
  const copy = getMessages(locale).taskViews;
  return sandbox === "workspace-write"
    ? <span className="automation-offline-hint">{copy.offlineAutomationHint}</span>
    : <span className="automation-meta-chip">{copy.sandboxNames[sandbox]}</span>;
}

export function AutomationPermissions({ locale, sandbox, onSandboxChange }: Props) {
  const copy = getMessages(locale).taskViews;
  return (
    <>
      <label>
        {copy.codexSandbox}
        <ForgeSelect value={sandbox} onChange={event => onSandboxChange(event.target.value as CodexAutomationSandbox)}>
          {codexAutomationSandboxes.map(value => <option key={value} value={value}>{copy.sandboxNames[value]}</option>)}
        </ForgeSelect>
      </label>
      <small>{copy.sandboxDescription[sandbox]}</small>
    </>
  );
}
