import { codexCapabilities, codexSandboxes, type CodexCapability, type CodexSandbox } from "@forge/core";
import { ForgeAlert, ForgeCheckbox, ForgeSelect } from "@forge/ui";
import { getMessages, type Locale } from "../../i18n";

type Props = {
  locale: Locale;
  sandbox: CodexSandbox;
  required: CodexCapability[];
  missing: CodexCapability[];
  onSandboxChange: (value: CodexSandbox) => void;
  onRequiredChange: (value: CodexCapability[]) => void;
};

export function AutomationPermissions({ locale, sandbox, required, missing, onSandboxChange, onRequiredChange }: Props) {
  const copy = getMessages(locale).taskViews;
  return (
    <>
      <label>
        {copy.codexSandbox}
        <ForgeSelect value={sandbox} onChange={event => onSandboxChange(event.target.value as CodexSandbox)}>
          {codexSandboxes.map(value => <option key={value} value={value}>{copy.sandboxNames[value]}</option>)}
        </ForgeSelect>
      </label>
      <div className="automation-control-group" role="group" aria-label={copy.requiredCapabilities}>
        <span className="automation-control-label">{copy.requiredCapabilities}</span>
        <div className="automation-chip-group">
          {codexCapabilities.map(capability => (
            <label className="automation-auth-check" key={capability}>
              <ForgeCheckbox
                checked={required.includes(capability)}
                onChange={event => onRequiredChange(event.target.checked
                  ? [...required, capability] : required.filter(value => value !== capability))}
              />
              {copy.capabilityNames[capability]}
            </label>
          ))}
        </div>
        {missing.length > 0 ? (
          <ForgeAlert tone="warning">
            {copy.missingCapabilities(missing.map(key => copy.capabilityNames[key]).join(locale === "zh" ? "、" : ", "))}
          </ForgeAlert>
        ) : <small>{copy.capabilityHint}</small>}
      </div>
    </>
  );
}
