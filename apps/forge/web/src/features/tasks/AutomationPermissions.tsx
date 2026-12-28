import { codexAutomationSandboxes, type CodexAutomationSandbox } from "@forge/core";
import { ForgeSelect } from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";

type Props = {
  locale: Locale;
  sandbox: CodexAutomationSandbox;
  onSandboxChange: (value: CodexAutomationSandbox) => void;
};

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
      {sandbox === "workspace-write-network" && <small>{copy.workspacePermissionHint}</small>}
    </>
  );
}
