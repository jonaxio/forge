import { modelTiers, type ModelTier, type resolveModelTier } from "@forge/core";
import { ForgeSelect } from "@forge/ui";
import { useId } from "react";
import { getMessages } from "../../i18n";

export function ModelTierField({ isZh, value, recommendation, onChange, disabled }: {
  isZh: boolean;
  value?: ModelTier;
  recommendation: ReturnType<typeof resolveModelTier>;
  onChange: (tier?: ModelTier) => void;
  disabled?: boolean;
}) {
  const { modelTier: copy, taskHints } = getMessages(isZh ? "zh" : "en");
  const id = useId();
  const { tier, configured, evidence } = recommendation;
  const description = value ? copy.manual : configured ? copy.configured : !evidence.length ? copy.unknown
    : evidence.map(item => <span key={item.label}>
        {item.label} {item.score}% · <time dateTime={item.updatedAt}>
          {copy.synced(new Date(item.updatedAt).toLocaleDateString(isZh ? "zh-CN" : "en-CA"))}
        </time>
      </span>);
  return (
    <div className="model-tier-field">
      <label data-forge-hint={taskHints.tier}>{copy.label}
        <ForgeSelect value={value ?? ""} disabled={disabled} aria-describedby={id}
          onChange={event => onChange(modelTiers.find(item => item === event.target.value))}>
          <option value="">{configured ? copy.inherited(copy[tier]) : copy.auto(copy[tier])}</option>
          {modelTiers.map(item => <option key={item} value={item}>{copy[item]}</option>)}
        </ForgeSelect>
      </label>
      <p id={id} className="forge-form-footnote" aria-live="polite">{description}</p>
    </div>
  );
}
